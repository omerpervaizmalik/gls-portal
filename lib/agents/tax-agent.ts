import { prisma } from "@/lib/prisma";
import { requirementsData } from "@/app/requirements/data";
import {
  AgentScanResult,
  ProposalCandidate,
  daysBetween,
  formatRs,
  maskSensitive,
  normalizePhone,
} from "./types";

function getTaxReturnChecklistSnippet(): string {
  const items = requirementsData["Requirements for Tax Filing Returns"] || [];
  return items
    .filter((line) => !line.startsWith("---"))
    .slice(0, 6)
    .map((line) => `• ${line}`)
    .join("\n");
}

export async function runTaxAgent(): Promise<AgentScanResult> {
  const proposals: ProposalCandidate[] = [];
  const now = new Date();

  const [activeFiscalYear, filings, taxClients] = await Promise.all([
    prisma.fiscalYear.findFirst({ where: { isActive: true }, orderBy: { year: "desc" } }),
    prisma.filing.findMany({
      include: {
        client: {
          select: {
            id: true,
            cfNo: true,
            name: true,
            cnic: true,
            ntn: true,
            strn: true,
            mobileNo: true,
            status: true,
            isPrivileged: true,
          },
        },
        logs: { orderBy: { timestamp: "desc" }, take: 1 },
      },
      orderBy: { year: "desc" },
    }),
    prisma.client.findMany({
      where: { status: "ACTIVE", clientType: "TAX" },
      select: {
        id: true,
        cfNo: true,
        name: true,
        mobileNo: true,
        cnic: true,
        ntn: true,
        isPrivileged: true,
        filings: { select: { year: true } },
      },
    }),
  ]);

  const targetYear =
    activeFiscalYear?.year ?? (now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear());
  const checklistSnippet = getTaxReturnChecklistSnippet();

  // 1. Missing Current Fiscal Year Filing Records
  const missingFilingClients = taxClients.filter(
    (c) => !c.filings.some((f) => f.year === targetYear)
  );
  if (missingFilingClients.length > 0) {
    // Emit individual proposals for up to 15 privileged/first clients, plus one batch option
    const batchIds = missingFilingClients.map((c) => c.id);
    proposals.push({
      dedupeKey: `TAX:MISSING_FY_BATCH:${targetYear}`,
      agent: "TAX",
      severity: missingFilingClients.length >= 5 ? "HIGH" : "MEDIUM",
      tier: "TIER_2",
      category: "MISSING_FY_FILINGS",
      title: `${missingFilingClients.length} Active Tax Clients Missing TY ${targetYear} Record`,
      summary: `Active TAX clients without a TY ${targetYear} filing entry include: ${missingFilingClients
        .slice(0, 5)
        .map((c) => c.name)
        .join(", ")}${missingFilingClients.length > 5 ? ` + ${missingFilingClients.length - 5} more` : ""}.`,
      suggestedAction: `Approve to auto-create PENDING TY ${targetYear} Filing rows for these clients.`,
      entityType: "Filing",
      entityUrl: `/tax-filings`,
      actionType: "CREATE_MISSING_FILINGS",
      actionPayload: { year: targetYear, clientIds: batchIds },
    });
  }

  // 2. Bottleneck Detection on Existing Filings
  for (const f of filings) {
    if (f.client.status !== "ACTIVE") continue;
    const lastTouch = f.logs[0]?.timestamp ?? f.updatedAt;
    const idleDays = daysBetween(lastTouch, now);

    // Stage A: Contacted but docs not received for > 5 days
    if (f.isContacted && !f.docsObtained && !f.isFiled && idleDays >= 5) {
      proposals.push({
        dedupeKey: `TAX:STUCK_DOCS:${f.id}`,
        agent: "TAX",
        severity: f.client.isPrivileged || idleDays >= 14 ? "HIGH" : "MEDIUM",
        tier: "TIER_2",
        category: "STUCK_AWAITING_DOCS",
        title: `Docs Pending (${idleDays}d): ${f.client.name} (TY ${f.year})`,
        summary: `Client CF ${f.client.cfNo} was contacted but documents have not been marked received for ${idleDays} days.`,
        suggestedAction: "Send a document checklist reminder on WhatsApp.",
        draftMessage: `Assalam-o-Alaikum ${f.client.name},\n\nGentle reminder to share your documents for Tax Year ${f.year} return filing (CF #${f.client.cfNo}):\n\n${checklistSnippet}\n\nPlease share photos/PDFs so we can prepare your return promptly.\n\nRegards, Get Legal Solution`,
        recipientPhone: normalizePhone(f.client.mobileNo),
        recipientName: f.client.name,
        entityType: "Filing",
        entityId: f.id,
        entityUrl: `/tax-filings`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `Collect tax docs: ${f.client.name} (TY ${f.year})`,
          description: `Follow up for pending TY ${f.year} documents (idle ${idleDays} days).`,
          priority: f.client.isPrivileged ? "HIGH" : "MEDIUM",
          dueInDays: 2,
        },
      });
    }

    // Stage B: Docs received, not draft ready for > 7 days
    if (f.docsObtained && !f.isDraftReady && !f.isFiled && idleDays >= 7) {
      proposals.push({
        dedupeKey: `TAX:STUCK_WORKING:${f.id}`,
        agent: "TAX",
        severity: idleDays >= 14 ? "HIGH" : "MEDIUM",
        tier: "TIER_2",
        category: "STUCK_IN_PREPARATION",
        title: `Draft Delayed (${idleDays}d): ${f.client.name} (TY ${f.year})`,
        summary: `Documents for TY ${f.year} (CF ${f.client.cfNo}) were obtained, but no draft has been marked ready for ${idleDays} days.`,
        suggestedAction: "Create or escalate a preparation task for your team.",
        entityType: "Filing",
        entityId: f.id,
        entityUrl: `/tax-filings`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `Prepare tax draft: ${f.client.name} (TY ${f.year})`,
          description: `Documents already obtained; complete TY ${f.year} return draft for CF #${f.client.cfNo}.`,
          priority: "HIGH",
          dueInDays: 2,
        },
      });
    }

    // Stage C: Draft ready, waiting to file > 3 days
    if (f.isDraftReady && !f.isFiled && idleDays >= 3) {
      proposals.push({
        dedupeKey: `TAX:STUCK_DRAFT:${f.id}`,
        agent: "TAX",
        severity: "HIGH",
        tier: "TIER_2",
        category: "DRAFT_AWAITING_FILING",
        title: `Draft Ready — Not Filed (${idleDays}d): ${f.client.name} (TY ${f.year})`,
        summary: `TY ${f.year} draft is ready for CF ${f.client.cfNo} and awaiting client approval / submission.`,
        suggestedAction: "Send approval reminder to client or complete filing in IRIS.",
        draftMessage: `Assalam-o-Alaikum ${f.client.name},\n\nYour Tax Year ${f.year} draft return is ready for review (CF #${f.client.cfNo}). Please confirm your approval so we can submit it on FBR IRIS.\n\nRegards, Get Legal Solution`,
        recipientPhone: normalizePhone(f.client.mobileNo),
        recipientName: f.client.name,
        entityType: "Filing",
        entityId: f.id,
        entityUrl: `/tax-filings`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `File approved draft: ${f.client.name} (TY ${f.year})`,
          description: `Get client sign-off and submit TY ${f.year} return on FBR IRIS.`,
          priority: "HIGH",
          dueInDays: 1,
        },
      });
    }

    // Stage D: Billed but not paid (or partial payment pending) > 14 days
    const pendingBal = Math.max(0, (f.billAmount || 0) - (f.paymentAmount || 0));
    if (f.isBilled && (!f.isPaid || pendingBal > 0) && idleDays >= 14) {
      proposals.push({
        dedupeKey: `TAX:UNPAID_FILING:${f.id}`,
        agent: "TAX",
        severity: pendingBal >= 25000 ? "HIGH" : "MEDIUM",
        tier: "TIER_2",
        category: "UNPAID_FILING",
        title: `Filing Payment Due: ${f.client.name} (TY ${f.year}${pendingBal > 0 ? ` • ${formatRs(pendingBal)}` : ""})`,
        summary: `CF ${f.client.cfNo} was billed ${idleDays} days ago (bill ${formatRs(f.billAmount)}, paid ${formatRs(f.paymentAmount)}).`,
        suggestedAction: "Send payment reminder for the tax filing fee.",
        draftMessage: `Assalam-o-Alaikum ${f.client.name},\n\nFriendly reminder regarding the pending fee${pendingBal > 0 ? ` of ${formatRs(pendingBal)}` : ""} for your Tax Year ${f.year} filing (CF #${f.client.cfNo}). Thank you!\n\nGet Legal Solution`,
        recipientPhone: normalizePhone(f.client.mobileNo),
        recipientName: f.client.name,
        entityType: "Filing",
        entityId: f.id,
        entityUrl: `/tax-filings`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `Tax fee follow-up: ${f.client.name} (TY ${f.year})`,
          description: `Recover pending tax filing fee (${formatRs(pendingBal)}).`,
          priority: "MEDIUM",
          dueInDays: 2,
        },
      });
    }

    // Stage E: Not yet contacted for active target fiscal year
    if (!f.isContacted && !f.isFiled && f.year === targetYear && idleDays >= 3) {
      proposals.push({
        dedupeKey: `TAX:NOT_CONTACTED:${f.id}`,
        agent: "TAX",
        severity: f.client.isPrivileged ? "HIGH" : "LOW",
        tier: "TIER_2",
        category: "NOT_CONTACTED",
        title: `Not Contacted Yet: ${f.client.name} (TY ${f.year})`,
        summary: `CF ${f.client.cfNo} has no contact logged for TY ${f.year}. IDs on file: CNIC ${maskSensitive(f.client.cnic)}, NTN ${f.client.ntn ? "present" : "missing"}.`,
        suggestedAction: "Approve to mark as Contacted after you reach out using the draft message.",
        draftMessage: `Assalam-o-Alaikum ${f.client.name},\n\nTax Year ${f.year} filing season is open. Please let us know when you're ready to share your documents (CF #${f.client.cfNo}).\n\nRegards, Get Legal Solution`,
        recipientPhone: normalizePhone(f.client.mobileNo),
        recipientName: f.client.name,
        entityType: "Filing",
        entityId: f.id,
        entityUrl: `/tax-filings`,
        actionType: "MARK_FILING_CONTACTED",
        actionPayload: { filingId: f.id, note: "Marked contacted via AI Command Center." },
      });
    }
  }

  return {
    agent: "TAX",
    proposals,
    summary: `TY ${targetYear} check: ${missingFilingClients.length} clients missing record | ${proposals.length} compliance alerts.`,
  };
}

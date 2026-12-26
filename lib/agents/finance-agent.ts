import { prisma } from "@/lib/prisma";
import {
  AgentScanResult,
  ProposalCandidate,
  daysBetween,
  formatRs,
  normalizePhone,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runFinanceAgent(): Promise<AgentScanResult> {
  const proposals: ProposalCandidate[] = [];
  const now = new Date();
  const staleQuoteCutoff = new Date(now.getTime() - 10 * DAY_MS);
  const overdueDisbCutoff = new Date(now.getTime() - 14 * DAY_MS);
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const [
    clientsWithLedger,
    pendingDisbursements,
    staleQuotations,
    unbilledTasks,
    filedNotBilled,
    currentExpenses,
    prevExpenses,
  ] = await Promise.all([
    prisma.client.findMany({
      where: {
        OR: [
          { ledgerEntries: { some: {} } },
          { invoices: { some: { status: "ISSUED" } } },
        ],
      },
      select: {
        id: true,
        cfNo: true,
        name: true,
        mobileNo: true,
        isPrivileged: true,
        ledgerEntries: {
          select: { type: true, amount: true, date: true },
          orderBy: { date: "asc" },
        },
      },
    }),
    prisma.disbursement.findMany({
      where: { status: "PENDING", date: { lt: overdueDisbCutoff } },
      include: { client: { select: { id: true, name: true, cfNo: true, mobileNo: true } } },
      orderBy: { date: "asc" },
      take: 50,
    }),
    prisma.quotation.findMany({
      where: { date: { lt: staleQuoteCutoff } },
      include: {
        client: {
          select: {
            id: true,
            name: true,
            cfNo: true,
            mobileNo: true,
            invoices: { select: { date: true, totalAmount: true } },
          },
        },
      },
      orderBy: { date: "desc" },
      take: 50,
    }),
    prisma.task.findMany({
      where: {
        status: "COMPLETED",
        isBillable: true,
        billableHours: { gt: 0 },
        matterId: { not: null },
      },
      include: {
        matter: {
          include: {
            client: { select: { id: true, name: true, cfNo: true, mobileNo: true } },
          },
        },
      },
      take: 30,
    }),
    prisma.filing.findMany({
      where: { isFiled: true, isBilled: false },
      include: { client: { select: { id: true, name: true, cfNo: true, mobileNo: true } } },
      orderBy: { year: "desc" },
      take: 50,
    }),
    prisma.expense.aggregate({
      where: { date: { gte: currentMonthStart } },
      _sum: { amount: true },
    }),
    prisma.expense.aggregate({
      where: { date: { gte: prevMonthStart, lt: currentMonthStart } },
      _sum: { amount: true },
    }),
  ]);

  let totalReceivables = 0;

  // 1. Overdue / Outstanding Ledger Balances
  for (const client of clientsWithLedger) {
    let debit = 0;
    let credit = 0;
    let lastDebitDate: Date | null = null;
    for (const entry of client.ledgerEntries) {
      if (entry.type === "DEBIT") {
        debit += entry.amount || 0;
        lastDebitDate = entry.date;
      } else if (entry.type === "CREDIT") {
        credit += entry.amount || 0;
      }
    }
    const balance = Math.round(debit - credit);
    if (balance <= 0) continue;

    totalReceivables += balance;
    const ageDays = lastDebitDate ? daysBetween(lastDebitDate, now) : 0;
    if (ageDays < 7 && balance < 50000) continue;

    const severity =
      ageDays >= 30 || balance >= 100000
        ? "HIGH"
        : ageDays >= 14 || balance >= 25000
          ? "MEDIUM"
          : "LOW";

    proposals.push({
      dedupeKey: `FINANCE:OUTSTANDING:${client.id}`,
      agent: "FINANCE",
      severity: client.isPrivileged && severity === "MEDIUM" ? "HIGH" : severity,
      tier: "TIER_2",
      category: "OUTSTANDING_BALANCE",
      title: `Pending Balance: ${client.name} (${formatRs(balance)})`,
      summary: `CF ${client.cfNo} has an outstanding ledger balance of ${formatRs(balance)} (total billed ${formatRs(debit)}, received ${formatRs(credit)}, last charge ${ageDays}d ago).`,
      suggestedAction: "Review ledger and send a polite payment reminder via WhatsApp.",
      draftMessage: `Assalam-o-Alaikum ${client.name},\n\nThis is a gentle reminder from Get Legal Solution regarding your outstanding balance of ${formatRs(balance)} (CF #${client.cfNo}). Kindly let us know once payment is arranged or share the transfer slip so we can update your ledger.\n\nThank you!`,
      recipientPhone: normalizePhone(client.mobileNo),
      recipientName: client.name,
      entityType: "Client",
      entityId: client.id,
      entityUrl: `/fams/ledger/${client.id}`,
      actionType: "CREATE_FOLLOWUP_TASK",
      actionPayload: {
        title: `Payment follow-up: ${client.name} (${formatRs(balance)})`,
        description: `Follow up on outstanding ledger balance of ${formatRs(balance)} for CF #${client.cfNo}.`,
        priority: severity === "HIGH" ? "HIGH" : "MEDIUM",
        dueInDays: 2,
      },
    });
  }

  // 2. Unreclaimed Pending Disbursements
  for (const d of pendingDisbursements) {
    const ageDays = daysBetween(d.date, now);
    proposals.push({
      dedupeKey: `FINANCE:DISBURSEMENT:${d.id}`,
      agent: "FINANCE",
      severity: d.amount >= 20000 || ageDays >= 30 ? "HIGH" : "MEDIUM",
      tier: "TIER_2",
      category: "PENDING_DISBURSEMENT",
      title: `Reclaim Disbursement: ${d.client.name} (${formatRs(d.amount)})`,
      summary: `Out-of-pocket disbursement "${d.description}" of ${formatRs(d.amount)} has been PENDING for ${ageDays} days.`,
      suggestedAction: "Bill or reclaim this disbursement from the client ledger.",
      draftMessage: `Assalam-o-Alaikum ${d.client.name},\n\nWe incurred a reimbursable disbursement of ${formatRs(d.amount)} for "${d.description}" (CF #${d.client.cfNo}). Please advise regarding settlement.\n\nRegards, Get Legal Solution`,
      recipientPhone: normalizePhone(d.client.mobileNo),
      recipientName: d.client.name,
      entityType: "Client",
      entityId: d.client.id,
      entityUrl: `/fams/ledger/${d.client.id}`,
      actionType: "CREATE_FOLLOWUP_TASK",
      actionPayload: {
        title: `Reclaim disbursement: ${d.client.name} (${formatRs(d.amount)})`,
        description: `Recover pending disbursement "${d.description}" (${formatRs(d.amount)}) dated ${d.date.toISOString().slice(0, 10)}.`,
        priority: "MEDIUM",
        dueInDays: 3,
      },
    });
  }

  // 3. Stale Quotations (never followed up with an invoice)
  for (const q of staleQuotations) {
    const hasLaterInvoice = q.client.invoices.some(
      (inv) => inv.date >= q.date && Math.abs(inv.totalAmount - q.totalAmount) < 1
    );
    if (hasLaterInvoice) continue;
    const ageDays = daysBetween(q.date, now);
    proposals.push({
      dedupeKey: `FINANCE:QUOTATION:${q.id}`,
      agent: "FINANCE",
      severity: ageDays >= 30 ? "MEDIUM" : "LOW",
      tier: "TIER_2",
      category: "STALE_QUOTATION",
      title: `Unconverted Quote: ${q.client.name} (${formatRs(q.totalAmount)})`,
      summary: `Quotation of ${formatRs(q.totalAmount)} sent ${ageDays} days ago has no matching invoice yet.`,
      suggestedAction: "Follow up with the client to confirm whether to proceed and invoice.",
      draftMessage: `Assalam-o-Alaikum ${q.client.name},\n\nChecking in regarding our quotation of ${formatRs(q.totalAmount)} shared ${ageDays} days ago. Would you like us to proceed with the service?\n\nRegards, Get Legal Solution`,
      recipientPhone: normalizePhone(q.client.mobileNo),
      recipientName: q.client.name,
      entityType: "Quotation",
      entityId: q.id,
      entityUrl: `/fams/quote`,
      actionType: "CREATE_FOLLOWUP_TASK",
      actionPayload: {
        title: `Follow up quote: ${q.client.name} (${formatRs(q.totalAmount)})`,
        description: `Confirm quotation (${formatRs(q.totalAmount)}) sent ${ageDays} days ago.`,
        priority: "LOW",
        dueInDays: 3,
      },
    });
  }

  // 4. Filed Tax Returns Not Yet Billed
  for (const f of filedNotBilled) {
    proposals.push({
      dedupeKey: `FINANCE:FILED_UNBILLED:${f.id}`,
      agent: "FINANCE",
      severity: "HIGH",
      tier: "TIER_2",
      category: "UNBILLED_FILING",
      title: `Filed but Unbilled: ${f.client.name} (TY ${f.year})`,
      summary: `Tax return for TY ${f.year} (CF ${f.client.cfNo}) is marked FILED, but no invoice has been issued yet.`,
      suggestedAction: "Issue an invoice in FAMS so revenue is tracked and auto-synced with Tax Filings.",
      entityType: "Filing",
      entityId: f.id,
      entityUrl: `/fams/invoice/new`,
      actionType: "CREATE_FOLLOWUP_TASK",
      actionPayload: {
        title: `Issue invoice: ${f.client.name} (TY ${f.year})`,
        description: `Tax return TY ${f.year} is filed but unbilled. Open FAMS Invoice to bill CF #${f.client.cfNo}.`,
        priority: "HIGH",
        dueInDays: 1,
      },
    });
  }

  // 5. Completed Billable Tasks Ready to Review for Billing
  if (unbilledTasks.length > 0) {
    const totalHours = unbilledTasks.reduce((sum, t) => sum + (t.billableHours || 0), 0);
    proposals.push({
      dedupeKey: `FINANCE:BILLABLE_TASKS:${now.getFullYear()}-${now.getMonth() + 1}`,
      agent: "FINANCE",
      severity: "MEDIUM",
      tier: "TIER_1",
      category: "BILLABLE_HOURS_REVIEW",
      title: `${unbilledTasks.length} Completed Billable Tasks (${totalHours.toFixed(1)} hrs)`,
      summary: `There are ${unbilledTasks.length} completed billable legal tasks totaling ${totalHours.toFixed(1)} hours linked to client matters. Verify they are invoiced.`,
      suggestedAction: "Open Task Manager or FAMS to verify billing coverage.",
      entityType: "Task",
      entityUrl: `/tasks`,
    });
  }

  // 6. Monthly Expense Spike Alert (Tier 1 informational)
  const currExp = currentExpenses._sum.amount || 0;
  const prevExp = prevExpenses._sum.amount || 0;
  if (prevExp > 0 && currExp > prevExp * 1.3 && currExp - prevExp > 25000) {
    const pct = Math.round(((currExp - prevExp) / prevExp) * 100);
    proposals.push({
      dedupeKey: `FINANCE:EXPENSE_SPIKE:${now.getFullYear()}-${now.getMonth() + 1}`,
      agent: "FINANCE",
      severity: "MEDIUM",
      tier: "TIER_1",
      category: "EXPENSE_SPIKE",
      title: `Monthly Expenses Up ${pct}% (${formatRs(currExp)})`,
      summary: `Current month expenses (${formatRs(currExp)}) are ${pct}% higher than last month (${formatRs(prevExp)}).`,
      suggestedAction: "Review expense breakdown in Financial Reports.",
      entityType: "Expense",
      entityUrl: `/fams/expenses`,
    });
  }

  return {
    agent: "FINANCE",
    proposals,
    summary: `Receivables: ${formatRs(totalReceivables)} | ${proposals.length} finance items flagged.`,
  };
}

import { prisma } from "@/lib/prisma";
import { AgentScanResult, ProposalCandidate, daysBetween, normalizePhone } from "./types";

export async function runClientAgent(): Promise<AgentScanResult> {
  const proposals: ProposalCandidate[] = [];
  const now = new Date();

  const [clients, staffUsers] = await Promise.all([
    prisma.client.findMany({
      where: { status: "ACTIVE" },
      select: {
        id: true,
        cfNo: true,
        name: true,
        cnic: true,
        email: true,
        mobileNo: true,
        ntn: true,
        clientType: true,
        isPrivileged: true,
        updatedAt: true,
        filings: { select: { updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 },
        matters: { select: { status: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 },
      },
    }),
    prisma.user.findMany({
      where: { role: { not: "CLIENT" } },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        profile: {
          select: {
            cnicNo: true,
            phoneNumber: true,
            whatsappNumber: true,
            lowerCourtNo: true,
            highCourtNo: true,
            taxBarNo: true,
          },
        },
      },
    }),
  ]);

  const blockedUsersCount = await prisma.user.count({ where: { role: "BLOCKED" } });

  for (const c of clients) {
    // 1. Incomplete client contact / identity fields (never reads irisPassword!)
    const missing: string[] = [];
    if (!c.mobileNo) missing.push("Mobile No");
    if (!c.email) missing.push("Email");
    if (!c.cnic) missing.push("CNIC");
    if (c.clientType === "TAX" && !c.ntn) missing.push("NTN");

    if (missing.length >= 2) {
      proposals.push({
        dedupeKey: `CLIENTS:INCOMPLETE:${c.id}`,
        agent: "CLIENTS",
        severity: c.isPrivileged ? "HIGH" : missing.length >= 3 ? "MEDIUM" : "LOW",
        tier: "TIER_2",
        category: "INCOMPLETE_PROFILE",
        title: `Incomplete Profile: ${c.name} (CF ${c.cfNo})`,
        summary: `Missing ${missing.join(", ")}. Complete profiles keep FBR filings, invoicing, and reminders accurate.`,
        suggestedAction: "Request missing details from client or update profile in Client Accounts.",
        draftMessage: c.mobileNo
          ? `Assalam-o-Alaikum ${c.name},\n\nTo keep your record up to date at Get Legal Solution (CF #${c.cfNo}), could you kindly share your missing details: ${missing.join(", ")}?\n\nThank you!`
          : undefined,
        recipientPhone: normalizePhone(c.mobileNo),
        recipientName: c.name,
        entityType: "Client",
        entityId: c.id,
        entityUrl: `/clients`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `Complete client profile: ${c.name}`,
          description: `Missing fields for CF #${c.cfNo}: ${missing.join(", ")}.`,
          priority: "LOW",
          dueInDays: 5,
        },
      });
    }

    // 2. Dormant Privileged Clients (no activity for 45+ days)
    const lastFiling = c.filings[0]?.updatedAt;
    const lastMatter = c.matters[0]?.updatedAt;
    const lastTouch = [c.updatedAt, lastFiling, lastMatter]
      .filter((d): d is Date => !!d)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    const idleDays = lastTouch ? daysBetween(lastTouch, now) : 0;

    if (c.isPrivileged && idleDays >= 45) {
      proposals.push({
        dedupeKey: `CLIENTS:PRIVILEGED_DORMANT:${c.id}`,
        agent: "CLIENTS",
        severity: "MEDIUM",
        tier: "TIER_2",
        category: "VIP_CHECKIN",
        title: `VIP Check-In Due: ${c.name} (${idleDays}d idle)`,
        summary: `Privileged client CF ${c.cfNo} has had no recorded updates for ${idleDays} days.`,
        suggestedAction: "Send a courtesy check-in message.",
        draftMessage: `Assalam-o-Alaikum ${c.name},\n\nChecking in from Get Legal Solution to see if you need any assistance with your tax or legal matters.\n\nWarm regards!`,
        recipientPhone: normalizePhone(c.mobileNo),
        recipientName: c.name,
        entityType: "Client",
        entityId: c.id,
        entityUrl: `/clients`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `VIP check-in: ${c.name}`,
          description: `No recorded activity for privileged client CF #${c.cfNo} in ${idleDays} days.`,
          priority: "MEDIUM",
          dueInDays: 3,
        },
      });
    }
  }

  // 3. Staff / Lawyer Profile Completeness
  for (const u of staffUsers) {
    if (u.role === "BLOCKED") continue;
    const p = u.profile;
    const missing: string[] = [];
    if (!p?.phoneNumber && !p?.whatsappNumber) missing.push("Phone/WhatsApp");
    if (!p?.cnicNo) missing.push("CNIC");
    if (!p?.lowerCourtNo && !p?.highCourtNo && !p?.taxBarNo) missing.push("Bar/License No");

    if (missing.length >= 2) {
      proposals.push({
        dedupeKey: `CLIENTS:STAFF_PROFILE:${u.id}`,
        agent: "CLIENTS",
        severity: "LOW",
        tier: "TIER_1",
        category: "STAFF_PROFILE_INCOMPLETE",
        title: `Incomplete Staff Profile: ${u.name || u.email}`,
        summary: `Missing ${missing.join(", ")} in UserProfile.`,
        suggestedAction: "Ask staff member to update their profile page.",
        entityType: "User",
        entityId: u.id,
        entityUrl: `/admin/users`,
      });
    }
  }

  // 4. Blocked Accounts Review
  if (blockedUsersCount > 0) {
    proposals.push({
      dedupeKey: `CLIENTS:BLOCKED_USERS:${blockedUsersCount}`,
      agent: "CLIENTS",
      severity: "LOW",
      tier: "TIER_3",
      category: "BLOCKED_USERS_AUDIT",
      title: `${blockedUsersCount} Blocked User Account(s)`,
      summary: `There are currently ${blockedUsersCount} user accounts marked BLOCKED. Periodically confirm access should remain revoked.`,
      suggestedAction: "Review in Access Management (Human-only action).",
      entityType: "User",
      entityUrl: `/admin/users`,
    });
  }

  return {
    agent: "CLIENTS",
    proposals,
    summary: `Audited ${clients.length} active clients and ${staffUsers.length} staff profiles | ${proposals.length} items flagged.`,
  };
}

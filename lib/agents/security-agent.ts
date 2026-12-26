import { prisma } from "@/lib/prisma";
import { BACKUP_META_SETTING_KEY } from "@/lib/backup-service";
import { AgentScanResult, ProposalCandidate, daysBetween } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runSecurityAgent(): Promise<AgentScanResult> {
  const proposals: ProposalCandidate[] = [];
  const now = new Date();
  const last24h = new Date(now.getTime() - DAY_MS);

  const [backupSetting, recentDeletes, recentDownloads, stalePermissions, filingsDocsNoNote] =
    await Promise.all([
      prisma.systemSetting.findUnique({ where: { key: BACKUP_META_SETTING_KEY } }),
      prisma.activityLog.groupBy({
        by: ["userId"],
        where: { action: "DELETE", timestamp: { gte: last24h } },
        _count: { id: true },
      }),
      prisma.activityLog.groupBy({
        by: ["userId"],
        where: { action: "DOWNLOAD", timestamp: { gte: last24h } },
        _count: { id: true },
      }),
      prisma.permission.findMany({
        where: { user: { role: "BLOCKED" } },
        include: { user: { select: { id: true, name: true, email: true } } },
      }),
      prisma.filing.count({
        where: { docsObtained: true, isFiled: false, updatedAt: { lt: new Date(now.getTime() - 30 * DAY_MS) } },
      }),
    ]);

  // 1. Cloud Backup Health Check
  const meta: any = backupSetting?.value || null;
  const lastBackupAt = meta?.lastBackupAt ? new Date(meta.lastBackupAt) : null;
  const backupAgeHours = lastBackupAt
    ? Math.round((now.getTime() - lastBackupAt.getTime()) / (60 * 60 * 1000))
    : null;

  if (!lastBackupAt || (backupAgeHours !== null && backupAgeHours >= 30)) {
    proposals.push({
      dedupeKey: `SECURITY:BACKUP_STALE:${now.toISOString().slice(0, 10)}`,
      agent: "SECURITY",
      severity: !lastBackupAt || (backupAgeHours ?? 0) >= 72 ? "CRITICAL" : "HIGH",
      tier: "TIER_2",
      category: "BACKUP_STALE",
      title: !lastBackupAt
        ? "No Cloud Backup Recorded"
        : `Cloud Backup Outdated (${backupAgeHours}h ago)`,
      summary: !lastBackupAt
        ? "No OneDrive restore point metadata was found in SystemSetting."
        : `Last OneDrive restore point was created ${backupAgeHours} hours ago (recommended: every 24h).`,
      suggestedAction: "Approve to trigger a fresh OneDrive cloud restore point immediately.",
      entityType: "Backup",
      entityUrl: `/admin/backup`,
      actionType: "TRIGGER_CLOUD_BACKUP",
      actionPayload: {},
    });
  }

  // 2. Unusual Delete Activity (last 24h)
  for (const grp of recentDeletes) {
    if (grp._count.id >= 5) {
      const user = await prisma.user.findUnique({
        where: { id: grp.userId },
        select: { name: true, email: true },
      });
      proposals.push({
        dedupeKey: `SECURITY:MASS_DELETE:${grp.userId}:${now.toISOString().slice(0, 10)}`,
        agent: "SECURITY",
        severity: "CRITICAL",
        tier: "TIER_3",
        category: "MASS_DELETE_ALERT",
        title: `Unusual Delete Activity: ${grp._count.id} deletes in 24h`,
        summary: `User ${user?.name || user?.email || grp.userId} performed ${grp._count.id} DELETE actions in the last 24 hours.`,
        suggestedAction: "Review Activity Logs immediately (Human-only security review).",
        entityType: "User",
        entityId: grp.userId,
        entityUrl: `/logs`,
      });
    }
  }

  // 3. High Download Volume (last 24h)
  for (const grp of recentDownloads) {
    if (grp._count.id >= 25) {
      const user = await prisma.user.findUnique({
        where: { id: grp.userId },
        select: { name: true, email: true },
      });
      proposals.push({
        dedupeKey: `SECURITY:MASS_DOWNLOAD:${grp.userId}:${now.toISOString().slice(0, 10)}`,
        agent: "SECURITY",
        severity: "HIGH",
        tier: "TIER_3",
        category: "HIGH_DOWNLOAD_ALERT",
        title: `High Download Volume: ${grp._count.id} files in 24h`,
        summary: `User ${user?.name || user?.email || grp.userId} downloaded ${grp._count.id} files in the last 24 hours.`,
        suggestedAction: "Verify this download activity in Activity Logs.",
        entityType: "User",
        entityId: grp.userId,
        entityUrl: `/logs`,
      });
    }
  }

  // 4. Stale Folder Permissions Held by BLOCKED Users
  for (const perm of stalePermissions) {
    proposals.push({
      dedupeKey: `SECURITY:BLOCKED_PERM:${perm.id}`,
      agent: "SECURITY",
      severity: "HIGH",
      tier: "TIER_2",
      category: "STALE_PERMISSION",
      title: `Revoke Folder Access: ${perm.user.name || perm.user.email} (BLOCKED)`,
      summary: `Blocked user still holds ${perm.canWrite ? "WRITE" : "READ"} permission on "${perm.folderPath}".`,
      suggestedAction: "Approve to revoke this stale OneDrive folder permission.",
      entityType: "Permission",
      entityId: perm.id,
      entityUrl: `/admin/users`,
      actionType: "REVOKE_PERMISSION",
      actionPayload: { permissionId: perm.id },
    });
  }

  // 5. Old Unfiled Filings with Docs Obtained (Archive Hygiene)
  if (filingsDocsNoNote > 0) {
    proposals.push({
      dedupeKey: `SECURITY:ARCHIVE_HYGIENE:${now.getFullYear()}-${now.getMonth() + 1}`,
      agent: "SECURITY",
      severity: "LOW",
      tier: "TIER_1",
      category: "ARCHIVE_HYGIENE",
      title: `${filingsDocsNoNote} Filings With Docs Idle > 30 Days`,
      summary: `${filingsDocsNoNote} unfiled tax returns have had documents marked obtained for over 30 days. Verify their OneDrive folders are organized.`,
      suggestedAction: "Audit client folders in File Archive.",
      entityType: "Filing",
      entityUrl: `/files`,
    });
  }

  // Silence unused import warning cleanly if daysBetween isn't needed elsewhere
  void daysBetween;

  return {
    agent: "SECURITY",
    proposals,
    summary: `Backup age: ${backupAgeHours === null ? "unknown" : `${backupAgeHours}h`} | ${proposals.length} security/archive checks flagged.`,
  };
}

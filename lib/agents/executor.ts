import { prisma } from "@/lib/prisma";
import { createOneDriveRestorePoint } from "@/lib/backup-service";

/**
 * Strict allowlisted Tier 2 action executor.
 * Tier 3 operations (financial deletions, user blocking, backup restore,
 * OneDrive file deletion, irisPassword access) are NEVER implemented here.
 */
export async function executeApprovedProposal(proposalId: string, adminUserId: string) {
  const proposal = await prisma.agentProposal.findUnique({ where: { id: proposalId } });
  if (!proposal) throw new Error("Proposal not found");
  if (proposal.tier === "TIER_3") {
    throw new Error("Tier 3 actions are human-only and cannot be auto-executed.");
  }
  if (!proposal.actionType) {
    throw new Error("No executable action attached to this proposal.");
  }

  const payload: any = proposal.actionPayload || {};
  let note = "";

  switch (proposal.actionType) {
    case "CREATE_FOLLOWUP_TASK": {
      const dueInDays = Number(payload.dueInDays) || 2;
      const deadline = new Date(Date.now() + dueInDays * 24 * 60 * 60 * 1000);
      const task = await prisma.task.create({
        data: {
          title: String(payload.title || proposal.title),
          description: String(payload.description || proposal.summary),
          priority: String(payload.priority || "MEDIUM"),
          status: "PENDING",
          deadline,
          matterId: payload.matterId || null,
          assignedToId: adminUserId,
          createdById: adminUserId,
        },
      });
      await prisma.taskLog.create({
        data: {
          taskId: task.id,
          userId: adminUserId,
          action: "TASK_CREATED",
          details: `Created via AI Command Center (${proposal.agent}): ${task.title}`,
        },
      });
      note = `Created task "${task.title}" due ${deadline.toLocaleDateString("en-PK")}.`;
      break;
    }

    case "ESCALATE_TASK_URGENT": {
      if (!payload.taskId) throw new Error("Missing taskId");
      await prisma.task.update({
        where: { id: payload.taskId },
        data: { priority: "URGENT" },
      });
      await prisma.taskLog.create({
        data: {
          taskId: payload.taskId,
          userId: adminUserId,
          action: "PRIORITY_ESCALATED",
          details: "Escalated to URGENT via AI Command Center.",
        },
      });
      note = "Task priority escalated to URGENT.";
      break;
    }

    case "DISMISS_REMINDER": {
      if (!payload.reminderId) throw new Error("Missing reminderId");
      await prisma.reminder.update({
        where: { id: payload.reminderId },
        data: { isDismissed: true },
      });
      note = "Reminder dismissed.";
      break;
    }

    case "MARK_FILING_CONTACTED": {
      if (!payload.filingId) throw new Error("Missing filingId");
      await prisma.filing.update({
        where: { id: payload.filingId },
        data: { isContacted: true },
      });
      await prisma.filingLog.create({
        data: {
          filingId: payload.filingId,
          userId: adminUserId,
          userName: "AI Command Center",
          stage: "Contacted",
          type: "CONTACT",
          note: String(payload.note || "Marked contacted upon admin approval."),
        },
      });
      note = "Filing marked as Contacted and logged.";
      break;
    }

    case "CREATE_MISSING_FILINGS": {
      const year = Number(payload.year);
      const clientIds: string[] = Array.isArray(payload.clientIds) ? payload.clientIds : [];
      if (!year || clientIds.length === 0) throw new Error("Invalid filing batch payload");
      let created = 0;
      for (const clientId of clientIds) {
        const exists = await prisma.filing.findUnique({
          where: { clientId_year: { clientId, year } },
          select: { id: true },
        });
        if (!exists) {
          await prisma.filing.create({
            data: { clientId, year, status: "PENDING" },
          });
          created++;
        }
      }
      note = `Created ${created} missing TY ${year} Filing record(s).`;
      break;
    }

    case "TRIGGER_CLOUD_BACKUP": {
      const meta = await createOneDriveRestorePoint("MANUAL");
      note = `Created OneDrive restore point: ${meta?.lastFileName || "completed"}.`;
      break;
    }

    case "REVOKE_PERMISSION": {
      if (!payload.permissionId) throw new Error("Missing permissionId");
      await prisma.permission.delete({ where: { id: payload.permissionId } });
      note = "Revoked stale folder permission.";
      break;
    }

    default:
      throw new Error(`Unsupported action type: ${proposal.actionType}`);
  }

  return await prisma.agentProposal.update({
    where: { id: proposal.id },
    data: {
      status: "EXECUTED",
      approvedById: adminUserId,
      executionNote: note,
      resolvedAt: new Date(),
    },
  });
}

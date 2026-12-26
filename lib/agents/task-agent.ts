import { prisma } from "@/lib/prisma";
import { AgentScanResult, ProposalCandidate, daysBetween } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runTaskAgent(): Promise<AgentScanResult> {
  const proposals: ProposalCandidate[] = [];
  const now = new Date();
  const next72h = new Date(now.getTime() + 3 * DAY_MS);
  const next48h = new Date(now.getTime() + 2 * DAY_MS);

  const [openTasks, openMatters, dueReminders, upcomingMeetings] = await Promise.all([
    prisma.task.findMany({
      where: { status: { not: "COMPLETED" } },
      include: {
        assignedTo: { select: { id: true, name: true, email: true } },
        matter: {
          include: { client: { select: { id: true, name: true, cfNo: true } } },
        },
      },
      orderBy: { deadline: "asc" },
    }),
    prisma.matter.findMany({
      where: { status: "OPEN" },
      include: {
        client: { select: { id: true, name: true, cfNo: true } },
        tasks: { where: { status: { not: "COMPLETED" } }, select: { id: true } },
      },
    }),
    prisma.reminder.findMany({
      where: { isDismissed: false, remindAt: { lte: next48h } },
      include: {
        task: { select: { id: true, title: true, status: true } },
        user: { select: { id: true, name: true } },
      },
      orderBy: { remindAt: "asc" },
      take: 30,
    }),
    prisma.meeting.findMany({
      where: { status: "SCHEDULED", scheduledAt: { gte: new Date(now.getTime() - 2 * 60 * 60 * 1000), lte: next72h } },
      orderBy: { scheduledAt: "asc" },
      take: 20,
    }),
  ]);

  // 1. Overdue & Due-Soon Tasks
  for (const t of openTasks) {
    if (t.deadline && t.deadline < now) {
      const lateDays = Math.max(1, daysBetween(t.deadline, now));
      proposals.push({
        dedupeKey: `TASKS:OVERDUE:${t.id}`,
        agent: "TASKS",
        severity: t.priority === "URGENT" || lateDays >= 3 ? "CRITICAL" : "HIGH",
        tier: "TIER_2",
        category: "OVERDUE_TASK",
        title: `Overdue Task (${lateDays}d): ${t.title}`,
        summary: `Assigned to ${t.assignedTo?.name || "Unassigned"} • Priority ${t.priority} • Status ${t.status}${t.matter ? ` • Matter: ${t.matter.title}` : ""}.`,
        suggestedAction: "Escalate to URGENT priority or mark completed once done.",
        entityType: "Task",
        entityId: t.id,
        entityUrl: `/tasks`,
        actionType: "ESCALATE_TASK_URGENT",
        actionPayload: { taskId: t.id },
      });
    } else if (t.deadline && t.deadline <= next72h) {
      const hrsLeft = Math.max(1, Math.round((t.deadline.getTime() - now.getTime()) / (60 * 60 * 1000)));
      proposals.push({
        dedupeKey: `TASKS:DUE_SOON:${t.id}`,
        agent: "TASKS",
        severity: hrsLeft <= 24 ? "HIGH" : "MEDIUM",
        tier: "TIER_1",
        category: "TASK_DUE_SOON",
        title: `Due in ${hrsLeft}h: ${t.title}`,
        summary: `Assigned to ${t.assignedTo?.name || "Unassigned"} • Priority ${t.priority} • Status ${t.status}.`,
        suggestedAction: "Check progress with assignee before deadline.",
        entityType: "Task",
        entityId: t.id,
        entityUrl: `/tasks`,
      });
    }

    // Unassigned tasks
    if (!t.assignedToId) {
      proposals.push({
        dedupeKey: `TASKS:UNASSIGNED:${t.id}`,
        agent: "TASKS",
        severity: t.priority === "URGENT" || t.priority === "HIGH" ? "HIGH" : "MEDIUM",
        tier: "TIER_1",
        category: "UNASSIGNED_TASK",
        title: `Unassigned Task: ${t.title}`,
        summary: `Task (${t.priority}, ${t.status}) has no assigned team member.`,
        suggestedAction: "Open Task Manager and assign an owner.",
        entityType: "Task",
        entityId: t.id,
        entityUrl: `/tasks`,
      });
    }

    // Stale tasks (no update for 10+ days)
    const idleDays = daysBetween(t.updatedAt, now);
    if (idleDays >= 10 && (!t.deadline || t.deadline >= now)) {
      proposals.push({
        dedupeKey: `TASKS:STALE:${t.id}`,
        agent: "TASKS",
        severity: "LOW",
        tier: "TIER_1",
        category: "STALE_TASK",
        title: `No Update (${idleDays}d): ${t.title}`,
        summary: `Task is still ${t.status} with no activity for ${idleDays} days (Owner: ${t.assignedTo?.name || "Unassigned"}).`,
        suggestedAction: "Review whether this task is blocked or can be closed.",
        entityType: "Task",
        entityId: t.id,
        entityUrl: `/tasks`,
      });
    }
  }

  // 2. Open Matters with Zero Active Tasks
  for (const m of openMatters) {
    if (m.tasks.length === 0) {
      proposals.push({
        dedupeKey: `TASKS:ORPHAN_MATTER:${m.id}`,
        agent: "TASKS",
        severity: "MEDIUM",
        tier: "TIER_2",
        category: "MATTER_NO_TASKS",
        title: `Open Matter Without Active Task: ${m.title}`,
        summary: `Matter for ${m.client.name} (CF ${m.client.cfNo}) is OPEN but has no active tasks scheduled.`,
        suggestedAction: "Approve to create a status-review task for this matter.",
        entityType: "Matter",
        entityId: m.id,
        entityUrl: `/tasks`,
        actionType: "CREATE_FOLLOWUP_TASK",
        actionPayload: {
          title: `Review open matter: ${m.title}`,
          description: `Open matter for ${m.client.name} has zero active tasks. Confirm next step or close matter.`,
          priority: "MEDIUM",
          matterId: m.id,
          dueInDays: 3,
        },
      });
    }
  }

  // 3. Due Reminders
  for (const r of dueReminders) {
    if (r.task.status === "COMPLETED") continue;
    const isPast = r.remindAt <= now;
    proposals.push({
      dedupeKey: `TASKS:REMINDER:${r.id}`,
      agent: "TASKS",
      severity: isPast ? "HIGH" : "MEDIUM",
      tier: "TIER_2",
      category: isPast ? "REMINDER_DUE" : "REMINDER_UPCOMING",
      title: `${isPast ? "Reminder Due" : "Upcoming Reminder"}: ${r.task.title}`,
      summary: `${r.note || "Scheduled reminder"} (${r.remindAt.toLocaleString("en-PK")}) for ${r.user.name || "user"}.`,
      suggestedAction: "Dismiss reminder once handled.",
      entityType: "Task",
      entityId: r.taskId,
      entityUrl: `/tasks`,
      actionType: "DISMISS_REMINDER",
      actionPayload: { reminderId: r.id },
    });
  }

  // 4. Upcoming Meetings (next 72h)
  for (const mt of upcomingMeetings) {
    const hrsUntil = Math.round((mt.scheduledAt.getTime() - now.getTime()) / (60 * 60 * 1000));
    proposals.push({
      dedupeKey: `TASKS:MEETING:${mt.id}`,
      agent: "TASKS",
      severity: hrsUntil <= 6 ? "HIGH" : hrsUntil <= 24 ? "MEDIUM" : "LOW",
      tier: "TIER_1",
      category: "UPCOMING_MEETING",
      title: `Meeting ${hrsUntil <= 0 ? "Now" : `in ${hrsUntil}h`}: ${mt.title}`,
      summary: `${mt.scheduledAt.toLocaleString("en-PK")} (${mt.durationMin} min)${mt.clientName ? ` • Client: ${mt.clientName}` : ""}${mt.location ? ` • ${mt.location}` : ""}.`,
      suggestedAction: mt.meetingUrl ? "Join meeting link or review notes." : "Prepare meeting notes in Command Center.",
      entityType: "Meeting",
      entityId: mt.id,
      entityUrl: `/agents?tab=meetings`,
    });
  }

  return {
    agent: "TASKS",
    proposals,
    summary: `Scanned ${openTasks.length} open tasks, ${openMatters.length} open matters, ${upcomingMeetings.length} upcoming meetings.`,
  };
}

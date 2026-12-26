import { prisma } from "@/lib/prisma";
import { runFinanceAgent } from "./finance-agent";
import { runTaxAgent } from "./tax-agent";
import { runTaskAgent } from "./task-agent";
import { runClientAgent } from "./client-agent";
import { runSecurityAgent } from "./security-agent";
import { AgentName, AgentScanResult, SEVERITY_RANK } from "./types";

const AGENT_RUNNERS: Record<AgentName, () => Promise<AgentScanResult>> = {
  FINANCE: runFinanceAgent,
  TAX: runTaxAgent,
  TASKS: runTaskAgent,
  CLIENTS: runClientAgent,
  SECURITY: runSecurityAgent,
};

export interface OrchestratorResult {
  runId: string;
  trigger: string;
  agents: {
    agent: AgentName;
    status: "SUCCESS" | "FAILED";
    found: number;
    created: number;
    durationMs: number;
    summary: string;
    error?: string;
  }[];
  totalFound: number;
  totalCreated: number;
  criticalCount: number;
  highCount: number;
  durationMs: number;
}

export async function runAllAgents(
  trigger: "MANUAL" | "CRON" = "MANUAL",
  onlyAgent?: AgentName
): Promise<OrchestratorResult> {
  const startedAt = Date.now();
  const masterRun = await prisma.agentRun.create({
    data: { agent: onlyAgent || "CHIEF_OF_STAFF", status: "RUNNING", trigger },
  });

  const targetAgents: AgentName[] = onlyAgent
    ? [onlyAgent]
    : ["FINANCE", "TAX", "TASKS", "CLIENTS", "SECURITY"];

  const agentSummaries: OrchestratorResult["agents"] = [];
  let totalFound = 0;
  let totalCreated = 0;
  let criticalCount = 0;
  let highCount = 0;

  for (const agentName of targetAgents) {
    const aStart = Date.now();
    const runRecord = await prisma.agentRun.create({
      data: { agent: agentName, status: "RUNNING", trigger },
    });

    try {
      const result = await AGENT_RUNNERS[agentName]();
      let created = 0;

      for (const p of result.proposals) {
        if (p.severity === "CRITICAL") criticalCount++;
        if (p.severity === "HIGH") highCount++;

        const existing = await prisma.agentProposal.findUnique({
          where: { dedupeKey: p.dedupeKey },
          select: { id: true, status: true, snoozedUntil: true },
        });

        if (!existing) {
          await prisma.agentProposal.create({
            data: {
              dedupeKey: p.dedupeKey,
              agent: p.agent,
              severity: p.severity,
              tier: p.tier,
              category: p.category,
              title: p.title,
              summary: p.summary,
              suggestedAction: p.suggestedAction ?? null,
              draftMessage: p.draftMessage ?? null,
              recipientPhone: p.recipientPhone ?? null,
              recipientName: p.recipientName ?? null,
              entityType: p.entityType ?? null,
              entityId: p.entityId ?? null,
              entityUrl: p.entityUrl ?? null,
              actionType: p.actionType ?? null,
              actionPayload: p.actionPayload ?? undefined,
              status: "PENDING",
            },
          });
          created++;
        } else if (existing.status === "PENDING") {
          // Refresh live summary/severity without clobbering dismissed/executed history
          await prisma.agentProposal.update({
            where: { id: existing.id },
            data: {
              severity: p.severity,
              title: p.title,
              summary: p.summary,
              suggestedAction: p.suggestedAction ?? null,
              draftMessage: p.draftMessage ?? null,
              recipientPhone: p.recipientPhone ?? null,
              recipientName: p.recipientName ?? null,
              actionPayload: p.actionPayload ?? undefined,
            },
          });
        } else if (
          existing.status === "SNOOZED" &&
          existing.snoozedUntil &&
          existing.snoozedUntil <= new Date()
        ) {
          // Wake expired snoozes back into PENDING
          await prisma.agentProposal.update({
            where: { id: existing.id },
            data: { status: "PENDING", snoozedUntil: null },
          });
        }
      }

      const durationMs = Date.now() - aStart;
      totalFound += result.proposals.length;
      totalCreated += created;

      await prisma.agentRun.update({
        where: { id: runRecord.id },
        data: {
          status: "SUCCESS",
          proposalsFound: result.proposals.length,
          proposalsCreated: created,
          durationMs,
          summary: result.summary,
          completedAt: new Date(),
        },
      });

      agentSummaries.push({
        agent: agentName,
        status: "SUCCESS",
        found: result.proposals.length,
        created,
        durationMs,
        summary: result.summary,
      });
    } catch (err: any) {
      const durationMs = Date.now() - aStart;
      const message = err?.message || "Agent scan failed";
      await prisma.agentRun.update({
        where: { id: runRecord.id },
        data: {
          status: "FAILED",
          durationMs,
          error: message,
          completedAt: new Date(),
        },
      });
      agentSummaries.push({
        agent: agentName,
        status: "FAILED",
        found: 0,
        created: 0,
        durationMs,
        summary: `Error: ${message}`,
        error: message,
      });
    }
  }

  const totalDuration = Date.now() - startedAt;
  const masterSummary = `Found ${totalFound} items (${totalCreated} new) — ${criticalCount} critical, ${highCount} high.`;

  await prisma.agentRun.update({
    where: { id: masterRun.id },
    data: {
      status: agentSummaries.some((a) => a.status === "FAILED") ? "FAILED" : "SUCCESS",
      proposalsFound: totalFound,
      proposalsCreated: totalCreated,
      durationMs: totalDuration,
      summary: masterSummary,
      completedAt: new Date(),
    },
  });

  // Push ONE consolidated briefing notification to all ADMIN users
  // (automatically reaches desktop browser AND Capacitor Android app via GlobalNotificationManager)
  if (totalCreated > 0 || trigger === "CRON") {
    const admins = await prisma.user.findMany({
      where: { role: "ADMIN" },
      select: { id: true },
    });

    const topPending = await prisma.agentProposal.findMany({
      where: { status: "PENDING" },
      take: 25,
      orderBy: { createdAt: "desc" },
    });
    topPending.sort((a, b) => (SEVERITY_RANK[b.severity as keyof typeof SEVERITY_RANK] || 0) - (SEVERITY_RANK[a.severity as keyof typeof SEVERITY_RANK] || 0));
    const topLine = topPending[0] ? ` Top: ${topPending[0].title}.` : "";

    for (const admin of admins) {
      await prisma.notification.create({
        data: {
          userId: admin.id,
          title: `AI Briefing: ${totalFound} Action Items (${totalCreated} New)`,
          message: `${criticalCount} critical, ${highCount} high priority.${topLine} Open Command Center to review.`,
          type: "REMINDER",
        },
      });
    }
  }

  return {
    runId: masterRun.id,
    trigger,
    agents: agentSummaries,
    totalFound,
    totalCreated,
    criticalCount,
    highCount,
    durationMs: totalDuration,
  };
}

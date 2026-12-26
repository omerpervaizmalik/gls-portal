import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { executeApprovedProposal } from "@/lib/agents/executor";
import { SEVERITY_RANK, ProposalSeverity } from "@/lib/agents/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = (await getServerSession(authOptions as any)) as any;
  if (!session || session.user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status") || "PENDING";
    const agent = searchParams.get("agent");

    const where: any = {};
    if (status && status !== "ALL") where.status = status;
    if (agent && agent !== "ALL") where.agent = agent;

    const [proposals, recentRuns, pendingAll] = await Promise.all([
      prisma.agentProposal.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        take: 150,
      }),
      prisma.agentRun.findMany({
        orderBy: { startedAt: "desc" },
        take: 30,
      }),
      prisma.agentProposal.findMany({
        where: { status: "PENDING" },
        select: { agent: true, severity: true, tier: true },
      }),
    ]);

    proposals.sort((a, b) => {
      const diff =
        (SEVERITY_RANK[b.severity as ProposalSeverity] || 0) -
        (SEVERITY_RANK[a.severity as ProposalSeverity] || 0);
      if (diff !== 0) return diff;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });

    const stats = {
      pendingTotal: pendingAll.length,
      critical: pendingAll.filter((p) => p.severity === "CRITICAL").length,
      high: pendingAll.filter((p) => p.severity === "HIGH").length,
      approvable: pendingAll.filter((p) => p.tier === "TIER_2").length,
      byAgent: {
        FINANCE: pendingAll.filter((p) => p.agent === "FINANCE").length,
        TAX: pendingAll.filter((p) => p.agent === "TAX").length,
        TASKS: pendingAll.filter((p) => p.agent === "TASKS").length,
        CLIENTS: pendingAll.filter((p) => p.agent === "CLIENTS").length,
        SECURITY: pendingAll.filter((p) => p.agent === "SECURITY").length,
      },
    };

    const lastMasterRun = recentRuns.find((r) => r.agent === "CHIEF_OF_STAFF") || recentRuns[0] || null;

    return NextResponse.json({ proposals, recentRuns, lastMasterRun, stats });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to load proposals" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const session = (await getServerSession(authOptions as any)) as any;
  if (!session || session.user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { id, action, snoozeDays } = body;
    if (!id || !action) {
      return NextResponse.json({ error: "id and action are required" }, { status: 400 });
    }

    if (action === "APPROVE") {
      try {
        const updated = await executeApprovedProposal(id, session.user.id);
        return NextResponse.json({ success: true, proposal: updated });
      } catch (execErr: any) {
        await prisma.agentProposal.update({
          where: { id },
          data: { status: "FAILED", executionNote: execErr?.message || "Execution failed" },
        });
        return NextResponse.json({ error: execErr?.message || "Execution failed" }, { status: 400 });
      }
    }

    if (action === "DISMISS") {
      const updated = await prisma.agentProposal.update({
        where: { id },
        data: {
          status: "DISMISSED",
          approvedById: session.user.id,
          resolvedAt: new Date(),
        },
      });
      return NextResponse.json({ success: true, proposal: updated });
    }

    if (action === "SNOOZE") {
      const days = Math.max(1, Math.min(30, Number(snoozeDays) || 3));
      const updated = await prisma.agentProposal.update({
        where: { id },
        data: {
          status: "SNOOZED",
          snoozedUntil: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
        },
      });
      return NextResponse.json({ success: true, proposal: updated });
    }

    if (action === "REOPEN") {
      const updated = await prisma.agentProposal.update({
        where: { id },
        data: { status: "PENDING", snoozedUntil: null, resolvedAt: null },
      });
      return NextResponse.json({ success: true, proposal: updated });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Update failed" }, { status: 500 });
  }
}

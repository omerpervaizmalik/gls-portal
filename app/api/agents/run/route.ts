import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { runAllAgents } from "@/lib/agents/orchestrator";
import { AgentName } from "@/lib/agents/types";

export const dynamic = "force-dynamic";

const VALID_AGENTS = new Set<AgentName>(["FINANCE", "TAX", "TASKS", "CLIENTS", "SECURITY"]);

function isCronAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(req: NextRequest) {
  const isCron = isCronAuthorized(req);
  if (!isCron) {
    const session = (await getServerSession(authOptions as any)) as any;
    if (!session || session.user?.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  try {
    const { searchParams } = new URL(req.url);
    const agentParam = searchParams.get("agent")?.toUpperCase() as AgentName | undefined;
    const onlyAgent = agentParam && VALID_AGENTS.has(agentParam) ? agentParam : undefined;
    const result = await runAllAgents(isCron ? "CRON" : "MANUAL", onlyAgent);
    return NextResponse.json(result);
  } catch (err: any) {
    console.error("Agent run error:", err);
    return NextResponse.json({ error: err?.message || "Agent run failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const isCron = isCronAuthorized(req);
  if (!isCron) {
    const session = (await getServerSession(authOptions as any)) as any;
    if (!session || session.user?.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  try {
    const body = await req.json().catch(() => ({}));
    const agentParam = String(body?.agent || "").toUpperCase() as AgentName;
    const onlyAgent = VALID_AGENTS.has(agentParam) ? agentParam : undefined;
    const result = await runAllAgents(isCron ? "CRON" : "MANUAL", onlyAgent);
    return NextResponse.json(result);
  } catch (err: any) {
    console.error("Agent run error:", err);
    return NextResponse.json({ error: err?.message || "Agent run failed" }, { status: 500 });
  }
}

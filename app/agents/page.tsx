"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import Sidebar from "@/components/Sidebar";
import {
  Bot,
  Play,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
  ExternalLink,
  MessageCircle,
  Wallet,
  Scale,
  ClipboardList,
  Users,
  ShieldCheck,
  Calendar,
  Plus,
  Trash2,
  AlertTriangle,
  History,
  Loader2,
  RotateCcw,
} from "lucide-react";

type AgentFilter = "ALL" | "FINANCE" | "TAX" | "TASKS" | "CLIENTS" | "SECURITY";
type StatusFilter = "PENDING" | "EXECUTED" | "SNOOZED" | "DISMISSED" | "FAILED" | "ALL";
type MainTab = "inbox" | "meetings" | "runs";

interface Proposal {
  id: string;
  agent: string;
  severity: string;
  tier: string;
  category: string;
  title: string;
  summary: string;
  suggestedAction?: string | null;
  draftMessage?: string | null;
  recipientPhone?: string | null;
  recipientName?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  entityUrl?: string | null;
  actionType?: string | null;
  status: string;
  executionNote?: string | null;
  snoozedUntil?: string | null;
  updatedAt: string;
}

interface AgentRun {
  id: string;
  agent: string;
  status: string;
  trigger: string;
  proposalsFound: number;
  proposalsCreated: number;
  durationMs?: number | null;
  summary?: string | null;
  error?: string | null;
  startedAt: string;
}

interface Meeting {
  id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  meetingUrl?: string | null;
  scheduledAt: string;
  durationMin: number;
  status: string;
  clientName?: string | null;
  notes?: string | null;
}

interface Stats {
  pendingTotal: number;
  critical: number;
  high: number;
  approvable: number;
  byAgent: Record<string, number>;
}

const AGENT_META: Record<string, { label: string; icon: any; badge: string }> = {
  FINANCE: { label: "Finance & Recovery", icon: Wallet, badge: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  TAX: { label: "Tax Compliance", icon: Scale, badge: "bg-amber-50 text-amber-700 border-amber-200" },
  TASKS: { label: "Tasks & Meetings", icon: ClipboardList, badge: "bg-blue-50 text-blue-700 border-blue-200" },
  CLIENTS: { label: "Clients & Users", icon: Users, badge: "bg-violet-50 text-violet-700 border-violet-200" },
  SECURITY: { label: "Files & Security", icon: ShieldCheck, badge: "bg-rose-50 text-rose-700 border-rose-200" },
};

const SEVERITY_STYLE: Record<string, string> = {
  CRITICAL: "bg-red-100 text-red-700 border-red-200",
  HIGH: "bg-orange-100 text-orange-700 border-orange-200",
  MEDIUM: "bg-amber-100 text-amber-700 border-amber-200",
  LOW: "bg-slate-100 text-slate-600 border-slate-200",
};

const TIER_STYLE: Record<string, { label: string; cls: string }> = {
  TIER_1: { label: "Info", cls: "bg-emerald-50 text-emerald-700" },
  TIER_2: { label: "Needs Approval", cls: "bg-amber-50 text-amber-700" },
  TIER_3: { label: "Human Only", cls: "bg-red-50 text-red-700" },
};

function buildWhatsAppUrl(phone?: string | null, text?: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  const encoded = text ? encodeURIComponent(text) : "";
  return `https://wa.me/${digits}${encoded ? `?text=${encoded}` : ""}`;
}

export default function AgentsCommandCenterPage() {
  const { data: session, status: authStatus } = useSession();
  const isAdmin = session?.user?.role === "ADMIN";

  const [tab, setTab] = useState<MainTab>("inbox");
  const [agentFilter, setAgentFilter] = useState<AgentFilter>("ALL");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("PENDING");

  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [recentRuns, setRecentRuns] = useState<AgentRun[]>([]);
  const [lastMasterRun, setLastMasterRun] = useState<AgentRun | null>(null);
  const [stats, setStats] = useState<Stats>({
    pendingTotal: 0,
    critical: 0,
    high: 0,
    approvable: 0,
    byAgent: { FINANCE: 0, TAX: 0, TASKS: 0, CLIENTS: 0, SECURITY: 0 },
  });
  const [meetings, setMeetings] = useState<Meeting[]>([]);

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  // New Meeting form
  const [showMeetingForm, setShowMeetingForm] = useState(false);
  const [meetingForm, setMeetingForm] = useState({
    title: "",
    clientName: "",
    scheduledAt: "",
    durationMin: 30,
    location: "",
    meetingUrl: "",
    notes: "",
  });

  const showNotice = useCallback((type: "ok" | "err", msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4500);
  }, []);

  const fetchInbox = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ status: statusFilter, agent: agentFilter });
      const res = await fetch(`/api/agents/proposals?${qs.toString()}`);
      if (!res.ok) throw new Error("Failed to load Command Center data");
      const data = await res.json();
      setProposals(data.proposals || []);
      setRecentRuns(data.recentRuns || []);
      setLastMasterRun(data.lastMasterRun || null);
      if (data.stats) setStats(data.stats);
    } catch (e: any) {
      showNotice("err", e?.message || "Could not load proposals");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, agentFilter, showNotice]);

  const fetchMeetings = useCallback(async () => {
    try {
      const res = await fetch("/api/agents/meetings");
      if (!res.ok) return;
      const data = await res.json();
      setMeetings(data.meetings || []);
    } catch {
      // ignore silently
    }
  }, []);

  useEffect(() => {
    if (authStatus === "authenticated" && isAdmin) {
      fetchInbox();
      fetchMeetings();
    } else if (authStatus !== "loading") {
      setLoading(false);
    }
  }, [authStatus, isAdmin, fetchInbox, fetchMeetings]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search).get("tab");
      if (p === "meetings" || p === "runs" || p === "inbox") setTab(p);
    }
  }, []);

  const handleRunScan = async (onlyAgent?: Exclude<AgentFilter, "ALL">) => {
    setRunning(true);
    try {
      const res = await fetch("/api/agents/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(onlyAgent ? { agent: onlyAgent } : {}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Scan failed");
      showNotice(
        "ok",
        `Scan complete: ${data.totalFound} items found (${data.totalCreated} new) in ${(data.durationMs / 1000).toFixed(1)}s.`
      );
      await fetchInbox();
    } catch (e: any) {
      showNotice("err", e?.message || "Agent scan failed");
    } finally {
      setRunning(false);
    }
  };

  const handleProposalAction = async (
    id: string,
    action: "APPROVE" | "DISMISS" | "SNOOZE" | "REOPEN"
  ) => {
    setBusyId(id);
    try {
      const res = await fetch("/api/agents/proposals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, snoozeDays: 3 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Action failed");
      const msg =
        action === "APPROVE"
          ? data?.proposal?.executionNote || "Approved and executed."
          : action === "SNOOZE"
            ? "Snoozed for 3 days."
            : action === "REOPEN"
              ? "Moved back to pending."
              : "Dismissed.";
      showNotice("ok", msg);
      await fetchInbox();
    } catch (e: any) {
      showNotice("err", e?.message || "Action failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch("/api/agents/meetings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(meetingForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to save meeting");
      setMeetingForm({
        title: "",
        clientName: "",
        scheduledAt: "",
        durationMin: 30,
        location: "",
        meetingUrl: "",
        notes: "",
      });
      setShowMeetingForm(false);
      showNotice("ok", "Meeting scheduled.");
      await fetchMeetings();
    } catch (e: any) {
      showNotice("err", e?.message || "Could not schedule meeting");
    }
  };

  const handleMeetingStatus = async (id: string, status: string) => {
    await fetch("/api/agents/meetings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    await fetchMeetings();
  };

  const handleDeleteMeeting = async (id: string) => {
    await fetch(`/api/agents/meetings?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await fetchMeetings();
  };

  const upcomingMeetingsCount = useMemo(
    () => meetings.filter((m) => m.status === "SCHEDULED").length,
    [meetings]
  );

  if (authStatus === "loading") {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-50">
        <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="flex h-full w-full bg-slate-50">
        <Sidebar />
        <main className="flex-1 flex items-center justify-center p-8">
          <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-md text-center shadow-sm">
            <ShieldCheck className="h-10 w-10 text-rose-500 mx-auto mb-3" />
            <h1 className="text-lg font-bold text-slate-900">Admin Access Required</h1>
            <p className="text-sm text-slate-500 mt-1">
              The AI Command Center is restricted to portal administrators.
            </p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full bg-slate-50">
      <Sidebar />

      <main className="flex-1 flex flex-col h-full overflow-y-auto">
        <header className="bg-white border-b border-slate-200 pl-16 lg:pl-8 pr-6 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4 sticky top-0 z-10">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-corporate-primary text-amber-400 shadow-sm">
              <Bot className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl md:text-2xl font-bold text-slate-900 tracking-tight">
                AI Command Center
              </h1>
              <p className="text-xs text-slate-500">
                Chief of Staff + 5 Specialist Agents •{" "}
                {lastMasterRun
                  ? `Last scan: ${new Date(lastMasterRun.startedAt).toLocaleString("en-PK")}`
                  : "No scan run yet"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchInbox()}
              disabled={loading || running}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              onClick={() => handleRunScan(agentFilter === "ALL" ? undefined : agentFilter)}
              disabled={running}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-amber-500/20 disabled:opacity-60"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {running
                ? "Scanning Portal..."
                : agentFilter === "ALL"
                  ? "Run All Agents"
                  : `Run ${agentFilter} Agent`}
            </button>
          </div>
        </header>

        <div className="p-4 md:p-8 space-y-6 max-w-7xl w-full mx-auto">
          {toast && (
            <div
              className={`rounded-xl px-4 py-3 text-sm font-medium border flex items-center gap-2 ${
                toast.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : "bg-red-50 border-red-200 text-red-800"
              }`}
            >
              {toast.type === "ok" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              )}
              {toast.msg}
            </div>
          )}

          {/* Briefing KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Pending Items</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">{stats.pendingTotal}</p>
            </div>
            <div className="bg-white p-5 rounded-xl border border-red-200 shadow-sm">
              <p className="text-xs font-semibold text-red-600 uppercase tracking-wider">Critical</p>
              <p className="text-2xl font-bold text-red-700 mt-1">{stats.critical}</p>
            </div>
            <div className="bg-white p-5 rounded-xl border border-amber-200 shadow-sm">
              <p className="text-xs font-semibold text-amber-600 uppercase tracking-wider">Needs Approval</p>
              <p className="text-2xl font-bold text-amber-700 mt-1">{stats.approvable}</p>
            </div>
            <div className="bg-white p-5 rounded-xl border border-blue-200 shadow-sm">
              <p className="text-xs font-semibold text-blue-600 uppercase tracking-wider">Upcoming Meetings</p>
              <p className="text-2xl font-bold text-blue-700 mt-1">{upcomingMeetingsCount}</p>
            </div>
          </div>

          {/* Primary Tabs */}
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
            {[
              { id: "inbox", label: `Approval Inbox (${stats.pendingTotal})`, icon: Bot },
              { id: "meetings", label: `Meetings (${upcomingMeetingsCount})`, icon: Calendar },
              { id: "runs", label: "Scan History", icon: History },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id as MainTab)}
                className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all ${
                  tab === t.id
                    ? "bg-corporate-primary text-white shadow-sm"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                }`}
              >
                <t.icon className="h-4 w-4" />
                {t.label}
              </button>
            ))}
          </div>

          {tab === "inbox" && (
            <div className="space-y-4">
              {/* Filters */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  {(["ALL", "FINANCE", "TAX", "TASKS", "CLIENTS", "SECURITY"] as AgentFilter[]).map(
                    (a) => {
                      const count = a === "ALL" ? stats.pendingTotal : stats.byAgent[a] || 0;
                      const label = a === "ALL" ? "All Agents" : AGENT_META[a].label;
                      return (
                        <button
                          key={a}
                          onClick={() => setAgentFilter(a)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                            agentFilter === a
                              ? "bg-amber-500 text-white border-amber-500"
                              : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                          }`}
                        >
                          {label} ({count})
                        </button>
                      );
                    }
                  )}
                </div>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700"
                >
                  <option value="PENDING">Pending</option>
                  <option value="EXECUTED">Executed</option>
                  <option value="SNOOZED">Snoozed</option>
                  <option value="DISMISSED">Dismissed</option>
                  <option value="FAILED">Failed</option>
                  <option value="ALL">All Statuses</option>
                </select>
              </div>

              {/* Proposals List */}
              {loading ? (
                <div className="bg-white rounded-xl border border-slate-200 p-12 text-center">
                  <Loader2 className="h-7 w-7 animate-spin text-amber-500 mx-auto" />
                </div>
              ) : proposals.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-12 text-center">
                  <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto mb-3" />
                  <p className="font-bold text-slate-800">All clear!</p>
                  <p className="text-xs text-slate-500 mt-1">
                    No {statusFilter === "ALL" ? "" : statusFilter.toLowerCase()} items match this filter. Click{" "}
                    <strong>Run All Agents</strong> to scan your portal now.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {proposals.map((p) => {
                    const meta = AGENT_META[p.agent] || AGENT_META.TASKS;
                    const Icon = meta.icon;
                    const tierMeta = TIER_STYLE[p.tier] || TIER_STYLE.TIER_2;
                    const waUrl = buildWhatsAppUrl(p.recipientPhone, p.draftMessage);
                    const isBusy = busyId === p.id;

                    return (
                      <div
                        key={p.id}
                        className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm hover:shadow-md transition-shadow"
                      >
                        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                          <div className="space-y-2 flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${meta.badge}`}
                              >
                                <Icon className="h-3 w-3" />
                                {p.agent}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                  SEVERITY_STYLE[p.severity] || SEVERITY_STYLE.LOW
                                }`}
                              >
                                {p.severity}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${tierMeta.cls}`}
                              >
                                {tierMeta.label}
                              </span>
                              {p.status !== "PENDING" && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                                  {p.status}
                                </span>
                              )}
                            </div>

                            <h3 className="text-sm md:text-base font-bold text-slate-900">{p.title}</h3>
                            <p className="text-xs md:text-sm text-slate-600">{p.summary}</p>
                            {p.suggestedAction && (
                              <p className="text-xs text-slate-500">
                                <span className="font-semibold text-slate-700">Suggested:</span>{" "}
                                {p.suggestedAction}
                              </p>
                            )}
                            {p.executionNote && (
                              <p className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-1.5">
                                {p.executionNote}
                              </p>
                            )}
                            {p.draftMessage && (
                              <details className="mt-2">
                                <summary className="text-xs font-semibold text-amber-700 cursor-pointer hover:underline">
                                  Preview WhatsApp draft message
                                </summary>
                                <pre className="mt-1.5 whitespace-pre-wrap text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 font-sans">
                                  {p.draftMessage}
                                </pre>
                              </details>
                            )}
                          </div>

                          {/* Action Buttons */}
                          <div className="flex flex-wrap lg:flex-col gap-2 shrink-0 lg:min-w-[165px]">
                            {p.status === "PENDING" && p.tier === "TIER_2" && p.actionType && (
                              <button
                                onClick={() => handleProposalAction(p.id, "APPROVE")}
                                disabled={isBusy}
                                className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                Approve & Run
                              </button>
                            )}

                            {waUrl && (
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-3 py-2 rounded-lg bg-[#25D366]/15 hover:bg-[#25D366]/25 text-emerald-800 border border-[#25D366]/40 text-xs font-bold flex items-center justify-center gap-1.5"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                Send WhatsApp
                              </a>
                            )}

                            {p.entityUrl && (
                              <Link
                                href={p.entityUrl}
                                className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Open Record
                              </Link>
                            )}

                            {p.status === "PENDING" && (
                              <div className="flex gap-1.5">
                                <button
                                  onClick={() => handleProposalAction(p.id, "SNOOZE")}
                                  disabled={isBusy}
                                  className="flex-1 px-2 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-semibold flex items-center justify-center gap-1"
                                  title="Snooze 3 days"
                                >
                                  <Clock className="h-3 w-3" />
                                  Snooze
                                </button>
                                <button
                                  onClick={() => handleProposalAction(p.id, "DISMISS")}
                                  disabled={isBusy}
                                  className="flex-1 px-2 py-1.5 rounded-lg border border-slate-200 hover:bg-red-50 text-slate-600 hover:text-red-700 text-[11px] font-semibold flex items-center justify-center gap-1"
                                >
                                  <XCircle className="h-3 w-3" />
                                  Dismiss
                                </button>
                              </div>
                            )}

                            {p.status !== "PENDING" && p.status !== "EXECUTED" && (
                              <button
                                onClick={() => handleProposalAction(p.id, "REOPEN")}
                                disabled={isBusy}
                                className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Reopen
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 text-xs text-blue-900">
                <strong>Phase 3 Note (WhatsApp Meta Business):</strong> Right now, draft messages use safe{" "}
                <code>wa.me</code> quick-send links so you stay in full control. When you are ready to connect your
                existing official Meta WhatsApp Business chatbot, we can wire these exact drafts directly to its Cloud API
                webhook — no personal number required.
              </div>
            </div>
          )}

          {tab === "meetings" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900">Scheduled Meetings & Appointments</h2>
                <button
                  onClick={() => setShowMeetingForm((s) => !s)}
                  className="px-3.5 py-2 rounded-xl bg-corporate-primary hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5"
                >
                  <Plus className="h-4 w-4" />
                  Schedule Meeting
                </button>
              </div>

              {showMeetingForm && (
                <form
                  onSubmit={handleCreateMeeting}
                  className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm grid grid-cols-1 md:grid-cols-2 gap-4"
                >
                  <input
                    required
                    placeholder="Meeting title *"
                    value={meetingForm.title}
                    onChange={(e) => setMeetingForm({ ...meetingForm, title: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                  <input
                    placeholder="Client / Party name"
                    value={meetingForm.clientName}
                    onChange={(e) => setMeetingForm({ ...meetingForm, clientName: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                  <input
                    required
                    type="datetime-local"
                    value={meetingForm.scheduledAt}
                    onChange={(e) => setMeetingForm({ ...meetingForm, scheduledAt: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                  <input
                    type="number"
                    min={5}
                    max={480}
                    placeholder="Duration (minutes)"
                    value={meetingForm.durationMin}
                    onChange={(e) =>
                      setMeetingForm({ ...meetingForm, durationMin: Number(e.target.value) || 30 })
                    }
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                  <input
                    placeholder="Location / Office / Court"
                    value={meetingForm.location}
                    onChange={(e) => setMeetingForm({ ...meetingForm, location: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                  <input
                    placeholder="Online meeting link (optional)"
                    value={meetingForm.meetingUrl}
                    onChange={(e) => setMeetingForm({ ...meetingForm, meetingUrl: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm"
                  />
                  <textarea
                    placeholder="Agenda / notes"
                    value={meetingForm.notes}
                    onChange={(e) => setMeetingForm({ ...meetingForm, notes: e.target.value })}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm md:col-span-2"
                    rows={2}
                  />
                  <div className="md:col-span-2 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowMeetingForm(false)}
                      className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold"
                    >
                      Save Meeting
                    </button>
                  </div>
                </form>
              )}

              {meetings.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-sm text-slate-500">
                  No meetings scheduled yet. Add one above and the Tasks & Meetings agent will remind you automatically.
                </div>
              ) : (
                <div className="space-y-3">
                  {meetings.map((m) => (
                    <div
                      key={m.id}
                      className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">{m.title}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              m.status === "COMPLETED"
                                ? "bg-emerald-50 text-emerald-700"
                                : m.status === "CANCELLED"
                                  ? "bg-slate-100 text-slate-500"
                                  : "bg-blue-50 text-blue-700"
                            }`}
                          >
                            {m.status}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {new Date(m.scheduledAt).toLocaleString("en-PK")} • {m.durationMin} min
                          {m.clientName ? ` • ${m.clientName}` : ""}
                          {m.location ? ` • ${m.location}` : ""}
                        </p>
                        {m.notes && <p className="text-xs text-slate-500 mt-1">{m.notes}</p>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {m.meetingUrl && (
                          <a
                            href={m.meetingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 text-xs font-semibold"
                          >
                            Join
                          </a>
                        )}
                        {m.status === "SCHEDULED" && (
                          <button
                            onClick={() => handleMeetingStatus(m.id, "COMPLETED")}
                            className="px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-semibold"
                          >
                            Mark Done
                          </button>
                        )}
                        <button
                          onClick={() => handleDeleteMeeting(m.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                          title="Delete meeting"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "runs" && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-3">Agent</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Trigger</th>
                      <th className="px-4 py-3">Found / New</th>
                      <th className="px-4 py-3">Summary</th>
                      <th className="px-4 py-3">Started</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentRuns.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                          No agent runs recorded yet.
                        </td>
                      </tr>
                    ) : (
                      recentRuns.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-bold text-slate-800">{r.agent}</td>
                          <td className="px-4 py-3">
                            <span
                              className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                                r.status === "SUCCESS"
                                  ? "bg-emerald-50 text-emerald-700"
                                  : r.status === "FAILED"
                                    ? "bg-red-50 text-red-700"
                                    : "bg-amber-50 text-amber-700"
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{r.trigger}</td>
                          <td className="px-4 py-3 text-slate-700 font-semibold">
                            {r.proposalsFound} / {r.proposalsCreated}
                          </td>
                          <td className="px-4 py-3 text-slate-600 max-w-md truncate">
                            {r.error || r.summary || "—"}
                          </td>
                          <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                            {new Date(r.startedAt).toLocaleString("en-PK")}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

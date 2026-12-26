export type AgentName = "FINANCE" | "TAX" | "TASKS" | "CLIENTS" | "SECURITY";
export type OrchestratorName = AgentName | "CHIEF_OF_STAFF";
export type ProposalSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
export type ProposalTier = "TIER_1" | "TIER_2" | "TIER_3";
export type ProposalStatus = "PENDING" | "EXECUTED" | "DISMISSED" | "SNOOZED" | "FAILED";

export interface ProposalCandidate {
  dedupeKey: string;
  agent: AgentName;
  severity: ProposalSeverity;
  tier: ProposalTier;
  category: string;
  title: string;
  summary: string;
  suggestedAction?: string;
  draftMessage?: string;
  recipientPhone?: string | null;
  recipientName?: string | null;
  entityType?: string;
  entityId?: string;
  entityUrl?: string;
  actionType?: string;
  actionPayload?: Record<string, any>;
}

export interface AgentScanResult {
  agent: AgentName;
  proposals: ProposalCandidate[];
  summary: string;
}

export const SEVERITY_RANK: Record<ProposalSeverity, number> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

export function daysBetween(a: Date, b: Date = new Date()): number {
  return Math.floor((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

export function formatRs(amount: number): string {
  return `Rs. ${Math.round(amount || 0).toLocaleString("en-US")}`;
}

/**
 * Normalizes Pakistani/international mobile numbers to digits only (e.g. 923001234567)
 * so wa.me links and future Meta WhatsApp Cloud API calls work consistently.
 */
export function normalizePhone(raw?: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("03") && digits.length === 11) {
    return `92${digits.slice(1)}`;
  }
  if (digits.startsWith("3") && digits.length === 10) {
    return `92${digits}`;
  }
  return digits.length >= 10 ? digits : null;
}

/**
 * Masks sensitive IDs like CNICs so logs/drafts never expose full numbers unnecessarily.
 */
export function maskSensitive(value?: string | null): string {
  if (!value) return "missing";
  const clean = value.trim();
  if (clean.length <= 4) return "****";
  return `****-${clean.slice(-4)}`;
}

// Pure display helpers for website checks (no React, no fetch), so they can
// be unit-tested. Re-exported from lib/website-checks.ts.

import type { WebsiteRunSummary, WebsiteSuggestion } from "./website-checks"

// ── Display helpers ─────────────────────────────────────────────────────────

export const SHARED_LINES_NOTICE =
  "This hotel's knowledge base is shared by its reservations and sales agents. Accepted changes affect both."

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—"
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "—"
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
}

// Backend reason codes ("robots_blocked") read as words.
export function humanize(code: string): string {
  const text = code.replace(/[_-]+/g, " ").trim()
  return text ? text[0].toUpperCase() + text.slice(1) : code
}

// One line for a run, honest about what it covered. A partial or failed run
// never reads as "no differences".
export function describeRun(run: WebsiteRunSummary): { label: string; detail: string; tone: "ok" | "warn" | "error" | "muted" } {
  const pages = `${run.pages_checked} of ${run.pages_selected} pages checked`
  const reasons = [
    ...Object.entries(run.failure_reasons ?? {}).map(([reason, n]) => `${humanize(reason)} (${n})`),
    ...(run.limits_reached ?? []).map((limit) => `Limit reached: ${humanize(limit)}`),
  ]
  const problems = [
    run.pages_failed ? `${run.pages_failed} failed` : null,
    run.pages_skipped ? `${run.pages_skipped} skipped` : null,
  ].filter(Boolean)
  const tail = [problems.join(", "), reasons.join("; ")].filter(Boolean).join(". ")
  switch (run.status) {
    case "running":
      return { label: "Checking now", detail: pages, tone: "muted" }
    case "succeeded":
      return {
        label:
          run.suggestions_published > 0
            ? `${run.suggestions_published} ${run.suggestions_published === 1 ? "difference" : "differences"} found`
            : "No differences found",
        detail: pages,
        tone: "ok",
      }
    case "partial":
      return {
        label: "Partial",
        detail: [
          pages,
          run.suggestions_published > 0 ? `${run.suggestions_published} differences found so far` : null,
          tail || null,
        ]
          .filter(Boolean)
          .join(". "),
        tone: "warn",
      }
    case "failed":
      return { label: "Failed", detail: [pages, tail || null].filter(Boolean).join(". "), tone: "error" }
    case "cancelled":
      return { label: "Cancelled", detail: pages, tone: "muted" }
  }
}

export function isHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== "https:") return "Use an https:// address."
    return null
  } catch {
    return "Enter a full address, starting with https://."
  }
}

export function decisionLabel(card: Pick<WebsiteSuggestion, "status" | "decision">): string {
  switch (card.status) {
    case "retired": return "Closed automatically"
    case "superseded": return "Replaced by a newer finding"
    case "closed": return "Closed"
    case "dismissed": return "Dismissed"
    case "accepted":
      if (card.decision === "edited") return "Accepted with an edited answer"
      if (card.decision === "staff_override") return "Answered by staff"
      return "Accepted"
    default: return "Open"
  }
}

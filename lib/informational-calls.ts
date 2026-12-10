// The results an informational call can have, and the dashboard's links into
// the call log. Every number on that page opens exactly the calls it counts,
// so the link builder and the call log's reader of those links live here.

export type InformationalOutcome =
  | "answered"
  | "sent_to_staff"
  | "transfer_not_completed"
  | "not_fully_answered"
  | "no_request"
  | "not_analyzed"

// The one set of labels, in display order: the dashboard, the call log's
// filter and its row badges all read it. Every call has exactly one. "Sent",
// not "connected": after a cold transfer nobody knows whether staff picked up.
export const INFORMATIONAL_OUTCOMES: {
  value: InformationalOutcome
  label: string
  hint: string
}[] = [
  {
    value: "answered",
    label: "Fully answered",
    hint: "The agent answered everything, with no transfer",
  },
  {
    value: "sent_to_staff",
    label: "Sent to staff",
    hint: "The agent transferred the call",
  },
  {
    value: "transfer_not_completed",
    label: "Transfer not completed",
    hint: "A transfer didn't go through, or the caller left during it",
  },
  {
    value: "not_fully_answered",
    label: "Not fully answered",
    hint: "A question or request was left open, with no transfer",
  },
  {
    value: "no_request",
    label: "No request",
    hint: "Hang-ups, wrong numbers, sales pitches and other non-guests",
  },
  {
    value: "not_analyzed",
    label: "Not analyzed",
    hint: "Not sorted yet, or the analysis failed",
  },
]

// Below this many calls a percentage says more than the data does.
const MIN_CALLS_FOR_PERCENT = 30

export function sharePercent(count: number, total: number): string | null {
  if (total < MIN_CALLS_FOR_PERCENT) return null
  return `${Math.round((count / total) * 100)}%`
}

export type ReasonCount = { reason: string; calls: number; transferred_calls: number }

// The busiest reasons, by all calls or only by those that went to staff. Ties
// keep the order they arrived in.
export function topReasons(reasons: ReasonCount[], transferredOnly: boolean, limit = 5) {
  return reasons
    .map((r) => ({ reason: r.reason, count: transferredOnly ? r.transferred_calls : r.calls }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
}

// Call-log filters that only exist as a link from the dashboard: the log shows
// them as one removable chip rather than as a dropdown.
export type CallDrilldown = {
  // Two or more reasons, matching a call about any of them. A single reason
  // uses the log's own dropdown.
  reasons: string[]
  kbSuggestionId: string | null
  // Only the calls that went to staff because of that question.
  kbLedToTransfer: boolean
}

export const NO_DRILLDOWN: CallDrilldown = {
  reasons: [],
  kbSuggestionId: null,
  kbLedToTransfer: false,
}

type CallsLink = {
  range?: { start: string; end: string } // omitted or empty = all time
  // An outcome, or every call where the agent answered a question.
  outcome?: InformationalOutcome | "questions_answered"
  reasons?: string[]
  transferred?: boolean
  kbSuggestionId?: string
  kbLedToTransfer?: boolean
  department?: string
}

export function informationalCallsHref(link: CallsLink = {}): string {
  const params = new URLSearchParams({ agent_mode: "informational" })
  if (link.range?.start) params.set("date_from", link.range.start)
  if (link.range?.end) params.set("date_to", link.range.end)
  if (link.outcome) params.set("outcome", link.outcome)
  for (const reason of link.reasons ?? []) params.append("call_reason", reason)
  if (link.transferred) params.set("transferred", "true")
  if (link.kbSuggestionId) params.set("kb_suggestion_id", link.kbSuggestionId)
  if (link.kbLedToTransfer) params.set("kb_led_to_transfer", "true")
  if (link.department) params.set("transfer_department", link.department)
  return `/call-log?${params}`
}

export function parseDrilldown(params: Pick<URLSearchParams, "get" | "getAll">): CallDrilldown {
  const reasons = params.getAll("call_reason")
  const kbSuggestionId = params.get("kb_suggestion_id")
  return {
    reasons: reasons.length > 1 ? reasons : [],
    kbSuggestionId,
    kbLedToTransfer: Boolean(kbSuggestionId) && params.get("kb_led_to_transfer") === "true",
  }
}

// What the chip says; null when there is nothing to show.
export function drilldownLabel(drilldown: CallDrilldown): string | null {
  const parts: string[] = []
  if (drilldown.reasons.length > 0) parts.push(drilldown.reasons.join(", "))
  if (drilldown.kbSuggestionId) {
    parts.push(
      drilldown.kbLedToTransfer
        ? "Sent to staff over one knowledge base question"
        : "Asked one knowledge base question",
    )
  }
  return parts.length > 0 ? parts.join(" · ") : null
}

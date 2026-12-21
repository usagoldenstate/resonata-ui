"use client"

// Website checks: the hotel enters its website once, the backend checks the
// guest-facing pages weekly and opens review cards where the website and the
// knowledge base disagree. Only a person changes an answer. Contract:
// docs/website-checks-api.md in the backend repo.

import { api, withQuery } from "./api"

// ── Settings ────────────────────────────────────────────────────────────────

export type WebsiteRunStatus = "running" | "succeeded" | "partial" | "failed" | "cancelled"

export type WebsiteRunSummary = {
  id: string
  trigger: string
  status: WebsiteRunStatus
  started_at: string | null
  finished_at: string | null
  pages_selected: number
  pages_checked: number
  pages_unchanged: number
  pages_failed: number
  pages_skipped: number
  limits_reached: string[]
  failure_reasons: Record<string, number>
  suggestions_published: number
  estimated_cost_usd: number | null
}

export type WebsitePageInclusion = "auto" | "included" | "excluded"

export type WebsitePageItem = {
  id: string
  url: string
  title: string | null
  inclusion: WebsitePageInclusion
  fetch_state: "pending" | "ok" | "failed" | "skipped" | "blocked" | "needs_review"
  problem: string | null
  property_match: "match" | "unknown" | "mismatch"
  last_checked_at: string | null
  last_changed_at: string | null
}

export type WebsiteOnboardingStatus = "not_started" | "first_review" | "handed_off"

export type WebsiteChecks = {
  hotel_id: string
  configured: boolean
  enabled: boolean
  property_url: string | null
  approved_roots: string[]
  include_urls: string[]
  exclude_urls: string[]
  config_revision: number | null
  onboarding_status: WebsiteOnboardingStatus
  next_run_at: string | null
  scan_requested_at: string | null
  running: boolean
  paused_globally: boolean
  can_edit: boolean
  shared_lines: boolean
  last_run: WebsiteRunSummary | null
  last_successful_run: WebsiteRunSummary | null
  pages: WebsitePageItem[]
}

export type WebsiteChecksUpdate = {
  enabled: boolean
  property_url: string
  approved_roots: string[]
  include_urls: string[]
  exclude_urls: string[]
  config_revision: number | null
}

export type WebsiteHandoffSummary = {
  pages_selected: number
  pages_checked: number
  pages_needing_manual_check: { url: string; problem: string | null }[]
  differences_found: number
  decided: number
  handed_to_hotel: number
  open: number
  text: string
}

function base(hotelId: string) {
  return `/api/v1/admin/hotels/${encodeURIComponent(hotelId)}/website-checks`
}

export function websiteChecksKey(hotelId: string) {
  return ["website-checks", hotelId] as const
}

export function fetchWebsiteChecks(hotelId: string) {
  return api<WebsiteChecks>(base(hotelId))
}

export function updateWebsiteChecks(hotelId: string, body: WebsiteChecksUpdate) {
  return api<WebsiteChecks>(base(hotelId), { method: "PUT", body })
}

export function requestWebsiteScan(hotelId: string) {
  return api<{ queued: boolean; already_queued: boolean }>(`${base(hotelId)}/scan`, {
    method: "POST",
    body: {},
  })
}

export function updateWebsitePage(
  hotelId: string,
  pageId: string,
  inclusion: WebsitePageInclusion,
  config_revision: number | null,
) {
  return api<WebsitePageItem & { config_revision: number | null }>(`${base(hotelId)}/pages/${encodeURIComponent(pageId)}`, {
    method: "PATCH",
    body: { inclusion, config_revision },
  })
}

export function closeWebsiteOnboarding(hotelId: string) {
  return api<{ summary: WebsiteHandoffSummary }>(`${base(hotelId)}/close-onboarding`, {
    method: "POST",
    body: {},
  })
}

export function fetchWebsiteHandoffSummary(hotelId: string) {
  return api<WebsiteHandoffSummary>(`${base(hotelId)}/handoff-summary`)
}

// ── Review cards ────────────────────────────────────────────────────────────

export type WebsiteSuggestionPhase = "weekly" | "first_review"
export type WebsiteSuggestionStatus = "open" | "accepted" | "dismissed" | "closed"

export type WebsiteEvidence = {
  url: string
  title: string | null
  quote: string
  value: string | null
  checked_at: string | null
  agrees: boolean
}

export type WebsiteSuggestion = {
  id: string
  version: number
  phase: WebsiteSuggestionPhase
  status: WebsiteSuggestionStatus | "retired" | "superseded"
  kind: "direct" | "needs_confirmation" | "editor"
  section_id: string | null
  section_title: string | null
  field_key: string | null
  field_label: string | null
  current_value: string | null
  proposed_value: string | null
  reason: string | null
  evidence: WebsiteEvidence[]
  accept_allowed: boolean
  accept_blocked_reason: string | null
  edit_allowed: boolean
  suspended: boolean
  refresh_required: boolean
  confirmed_absent: { id: string; question: string }[]
  caller_interest: {
    calls: number
    transfers: number
    questions: { id: string; question: string }[]
  } | null
  editor_link: string | null
  created_at: string
  updated_at: string
  decision: null | "accepted" | "edited" | "dismissed" | "staff_override"
  applied_value: string | null
  decided_at: string | null
  decided_by: string | null
}

export type WebsiteSuggestionList = {
  items: WebsiteSuggestion[]
  counts: { open: number; needs_confirmation: number; first_review_open: number }
  onboarding_status: WebsiteOnboardingStatus
  enabled: boolean
  paused: boolean
  shared_lines: boolean
  last_successful_check_at: string | null
  last_run: WebsiteRunSummary | null
}

export type WebsiteSuggestionQuery = {
  hotel_id: string
  phase: WebsiteSuggestionPhase
  status: WebsiteSuggestionStatus
  q?: string
}

export function websiteSuggestionsKey(params: WebsiteSuggestionQuery) {
  return ["website-suggestions", params.hotel_id, params.phase, params.status, params.q ?? ""] as const
}

export function fetchWebsiteSuggestions(params: WebsiteSuggestionQuery) {
  return api<WebsiteSuggestionList>(withQuery("/api/v1/website-suggestions", params))
}

export type WebsiteAcceptBody = {
  version: number
  value?: string
  resolve_question_ids?: string[]
  reconcile_confirmed_absent_ids?: string[]
}

function action(hotelId: string, id: string, verb: string) {
  return withQuery(`/api/v1/website-suggestions/${encodeURIComponent(id)}/${verb}`, {
    hotel_id: hotelId,
  })
}

export function acceptWebsiteSuggestion(hotelId: string, id: string, body: WebsiteAcceptBody) {
  return api<{ card: WebsiteSuggestion; kb_revision: number }>(action(hotelId, id, "accept"), {
    method: "POST",
    body,
  })
}

export function dismissWebsiteSuggestion(hotelId: string, id: string, version: number) {
  return api<{ card: WebsiteSuggestion }>(action(hotelId, id, "dismiss"), {
    method: "POST",
    body: { version },
  })
}

export function restoreWebsiteSuggestion(hotelId: string, id: string, version: number) {
  return api<{ card: WebsiteSuggestion }>(action(hotelId, id, "restore"), {
    method: "POST",
    body: { version },
  })
}

export function handOffWebsiteSuggestion(hotelId: string, id: string, version: number) {
  return api<{ card: WebsiteSuggestion }>(action(hotelId, id, "hand-off"), {
    method: "POST",
    body: { version },
  })
}

export {
  SHARED_LINES_NOTICE,
  decisionLabel,
  describeRun,
  formatDay,
  formatWhen,
  humanize,
  isHttpsUrl,
} from "./website-checks-format"

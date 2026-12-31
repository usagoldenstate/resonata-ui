"use client"

import { ApiError, statusMessage } from "./api-error"
import { checkKnowledgeWrite } from "./kb-limits"
import { env } from "./env"
import type { InformationalOutcome, ReasonCount } from "./informational-calls"
import type { HotelLines } from "./product-lines"

export { ApiError }

type Options = {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH"
  body?: unknown
  // Default true. Turn off for endpoints that don't return JSON (rare).
  parseJson?: boolean
  // Wire through to fetch() so callers can cancel long-running requests
  // (research/scrape, etc). AbortError surfaces as a thrown DOMException;
  // callers should catch and ignore rather than treating as failure.
  signal?: AbortSignal
  // How long the server may take, body included. Set it only for work that is
  // known to run for minutes.
  timeoutMs?: number
}

// Live PMS catalogs can take a while, so the everyday limit is a generous one.
const DEFAULT_TIMEOUT_MS = 2 * 60_000
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
// Research, auto-fill, document uploads and streams.
export const LONG_TIMEOUT_MS = 15 * 60_000

// A string[] is emitted as a repeated key (`?hotel_id=a&hotel_id=b`), which
// is how the backend's multi-hotel scope dependency reads it.
export type QueryValue = string | number | boolean | string[] | null | undefined
type TokenGetter = (options?: { skipCache?: boolean }) => Promise<string | null>
// `saving`: the refused request was not a plain read, so the user is waiting on it.
type UnauthorizedHandler = (attempt: { saving: boolean }) => Promise<void>

let clerkTokenGetter: TokenGetter | null = null
let unauthorizedHandler: UnauthorizedHandler | null = null
// Requests that fail together share one run of the handler.
let endingSession: Promise<void> | null = null

export function __setClerkTokenGetter(getter: TokenGetter) {
  clerkTokenGetter = getter
}

export function __setUnauthorizedHandler(handler: UnauthorizedHandler) {
  unauthorizedHandler = handler
}

export function withQuery(path: string, params: Record<string, QueryValue>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    if (Array.isArray(value)) {
      // Repeated key, blanks dropped, de-duplicated in order. An empty array
      // emits nothing — the caller decides whether that is an error.
      const seen = new Set<string>()
      for (const item of value) {
        const cleaned = String(item).trim()
        if (cleaned && !seen.has(cleaned)) {
          seen.add(cleaned)
          search.append(key, cleaned)
        }
      }
      continue
    }
    search.set(key, String(value))
  }
  const query = search.toString()
  return query ? `${path}?${query}` : path
}

function endSession(saving: boolean): Promise<void> {
  endingSession ??= (unauthorizedHandler?.({ saving }) ?? Promise.resolve()).finally(() => {
    endingSession = null
  })
  return endingSession
}

// A new token after a 401, or null when Clerk has no session any more. Throws
// when Clerk can't be reached, which says nothing about the session.
async function freshToken(): Promise<string | null> {
  try {
    return (await clerkTokenGetter?.({ skipCache: true })) ?? null
  } catch (error) {
    const offline =
      error instanceof TypeError || (error as { code?: unknown } | null)?.code === "clerk_offline"
    if (offline) throw error
    return null
  }
}

type RequestInitOptions = {
  method: string
  body?: BodyInit
  json: boolean
  signal?: AbortSignal
  timeoutMs?: number
}

// The one place that calls fetch(): base URL, auth, ngrok header, time limit,
// and non-2xx -> ApiError. `read` consumes the response inside the time limit.
async function request<T>(
  path: string,
  init: RequestInitOptions,
  read: (res: Response) => T | Promise<T>,
): Promise<T> {
  if (!env.apiUrl) {
    throw new ApiError(
      0,
      path,
      "NEXT_PUBLIC_API_URL is not set — UI cannot reach the backend.",
    )
  }
  const url = `${env.apiUrl.replace(/\/$/, "")}${path}`
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (init.signal?.aborted) cancel()
  init.signal?.addEventListener("abort", cancel, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    cancel()
  }, init.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  const attempt = (token: string | null | undefined) => {
    const headers: Record<string, string> = {
      "ngrok-skip-browser-warning": "true",
    }
    // FormData bodies set their own multipart Content-Type (with boundary).
    if (init.json) headers["Content-Type"] = "application/json"
    if (token) headers.Authorization = `Bearer ${token}`
    return fetch(url, {
      method: init.method,
      headers,
      body: init.body,
      signal: controller.signal,
    })
  }

  let stream = false
  try {
    let res = await attempt(await clerkTokenGetter?.())
    if (res.status === 401 && clerkTokenGetter) {
      // The token may just have expired: try once more with a new one. The
      // backend checks it before running anything, so nothing happens twice.
      const token = await freshToken()
      if (token) res = await attempt(token)
      if (res.status === 401) await endSession(init.method !== "GET")
    }
    if (!res.ok) {
      let body: unknown = undefined
      try {
        body = await res.json()
      } catch {
        // non-JSON error body — keep going
      }
      throw new ApiError(res.status, url, statusMessage(res.status), body)
    }
    const result = await read(res)
    stream = result instanceof Response
    return result
  } catch (error) {
    if (timedOut) {
      throw new ApiError(
        0,
        url,
        "The server took too long to answer. It may still finish: reload the page to check before trying again.",
      )
    }
    throw error
  } finally {
    clearTimeout(timer)
    // A stream is still being read, so its caller must stay able to cancel it.
    if (!stream) init.signal?.removeEventListener("abort", cancel)
  }
}

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  return (await apiWithHeaders<T>(path, opts)).data
}

// api() for the few calls whose response headers matter.
async function apiWithHeaders<T>(
  path: string,
  opts: Options = {},
): Promise<{ data: T; headers: Headers }> {
  const method = opts.method ?? "GET"
  const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  if (body !== undefined) checkKnowledgeWrite(method, path, body)
  return request(
    path,
    { method, body, json: true, signal: opts.signal, timeoutMs: opts.timeoutMs },
    async (res) => ({
      data: opts.parseJson === false ? (undefined as T) : ((await res.json()) as T),
      headers: res.headers,
    }),
  )
}

function streamable(res: Response): Response {
  if (!res.body) {
    throw new ApiError(0, res.url, "Response body is not streamable in this browser.")
  }
  return res
}

// Streaming variant of api(): POSTs and returns the raw Response so callers
// can read an SSE body incrementally (see lib/sse.ts). Same base URL, auth,
// ngrok header, and non-2xx -> ApiError semantics as api(). Used by the
// reporting insights chat (lib/reporting-chat.ts) — EventSource can't POST or
// send an Authorization header, hence fetch + reader. The time limit covers the
// wait for the stream to start, not the stream itself.
export function apiStream(
  path: string,
  opts: { body: unknown; signal?: AbortSignal },
): Promise<Response> {
  return request(
    path,
    {
      method: "POST",
      body: JSON.stringify(opts.body),
      json: true,
      signal: opts.signal,
      timeoutMs: LONG_TIMEOUT_MS,
    },
    streamable,
  )
}

// apiStream() for a multipart upload (Knowledge Base "Add from document").
export function apiStreamForm(
  path: string,
  opts: { form: FormData; signal?: AbortSignal },
): Promise<Response> {
  return request(
    path,
    {
      method: "POST",
      body: opts.form,
      json: false,
      signal: opts.signal,
      timeoutMs: LONG_TIMEOUT_MS,
    },
    streamable,
  )
}

export type CallMetricsSummary = {
  total_calls: number
  calls_booked: number
  // Funnel middle stage: calls that sent a booking link (superset of
  // calls_booked, so total_calls >= links_sent >= calls_booked).
  links_sent: number
  // Sum of call durations over the window; powers the Total Call Minutes /
  // Avg Call Duration tiles.
  total_call_seconds: number
  conversion_rate: number
  missed_opportunities: number
  attribution_last_discovered_at: string | null
}

// "projected" today; widen to add "actualized" once realized revenue ships.
export type RevenueBasis = "projected"

export type RevenueTrendRow = {
  date: string
  revenue_cents: number
  booking_count: number
}

export type RevenueSummary = {
  basis: RevenueBasis
  is_estimate: boolean
  currency: string
  total_revenue_cents: number
  booking_count: number
  // Bookings counted but withheld from total_revenue_cents (foreign currency or
  // no projected price yet). booking_count - excluded_from_total feeds the money.
  excluded_from_total: number
  room_nights: number
  avg_booking_value_cents: number | null
  // ADR computed server-side over night-bearing bookings only; null when
  // room_nights is 0. Don't derive ADR as total_revenue_cents / room_nights —
  // rows with revenue but no stay dates would overstate it.
  adr_cents: number | null
  attribution_last_discovered_at: string | null
  // "day" for windows up to 183 days; "month" (date = first of month) beyond
  // that, including all time, so the trend chart stays readable.
  trend_bucket: "day" | "month"
  trend: RevenueTrendRow[]
}

export type CallMetricsHourlyResponse = {
  coverage_days: number
  hours: Array<{
    hour: number
    calls: number
    avg_calls: number
  }>
}

export type CallMetricsDailyRow = {
  date: string
  calls: number
  booked: number
}

export type CallMetricsMonthlyRow = {
  month: string
  calls: number
  booked: number
}

export type NotBookedTaxonomyCategory = {
  name: string
  addressable: boolean
  catch_all: string
  subcategories: string[]
}

export type NotBookedTaxonomyResponse = {
  categories: NotBookedTaxonomyCategory[]
}

export type NotBookedSubcategoryCount = {
  name: string
  count: number
  percentage: number
}

export type NotBookedCategoryBreakdown = {
  category: string
  count: number
  percentage: number
  subcategories: NotBookedSubcategoryCount[]
}

export type NotBookedBreakdownResponse = {
  total_not_booked: number
  prior_period_total: number
  addressable_count: number
  addressable_percentage: number
  lost_revenue_cents_estimate: number | null
  lost_revenue_is_estimate: boolean
  attribution_last_discovered_at: string | null
  categories: NotBookedCategoryBreakdown[]
}

export type NotBookedSeasonalityRow = {
  month: string
  category: string
  count: number
}

export type FaqCategoryCount = {
  category: string
  count: number
  percentage: number
}

export type FaqVariant = {
  question: string | null // verbatim phrasing; null when redacted for privacy
  count: number
}

export type FaqQuestion = {
  question: string
  category: string
  count: number
  // Semantic grouping: null group_id means the row came from the lexical
  // fallback path (call not yet processed by the FAQ grouper).
  group_id: string | null
  variants: FaqVariant[]
}

export type FaqCoverageGap = {
  label: string
  count: number
}

export type FaqResponse = {
  total_questions: number
  unique_questions: number
  calls_with_questions: number
  prior_period_total: number
  categories: FaqCategoryCount[]
  questions: FaqQuestion[]
  coverage_gaps: FaqCoverageGap[]
}

export type FaqOccurrence = {
  question: string | null // verbatim phrasing; null when redacted for privacy
  asked_at: string // ISO datetime (UTC)
  provider_call_id: string | null // the id the Call Log page filters on
}

// One page of individual mentions behind a FAQ phrasing, newest first.
export type FaqOccurrencesResponse = {
  total: number // matching occurrences across all pages
  occurrences: FaqOccurrence[]
}

export type CallAnalyticsSummary = {
  status: string
  assessment: string | null
  sentiment: string | null
  booking_made: boolean | null
  not_bookable_reason: string | null
  not_booked_reason_category: string | null
  not_booked_reason_subcategory: string | null
  not_booked_reason_version: string | null
  // Informational calls only; null on every other call. The reasons are names
  // from the backend's closed list (fetchCallReasons).
  call_reason: string | null
  call_reason_secondary: string[] | null
  questions_answered: boolean | null
  knowledge_gap: boolean | null
}

export type CallListItem = {
  outcome: CallOutcomeFilter
  id: string
  provider_call_id: string
  hotel_id: string | null
  // Which inbound line the call arrived on. "sales" = the hotel's sales
  // department's no-answer forward, answered by the sales intake assistant
  // (no booking; a SalesInquiry is recorded instead). Mirrors CallRecord.line.
  line: CallLine
  // Which agent the guest line ran for this call, stamped when it started.
  // null on sales calls and on calls from before the stamp existed (those ran
  // the bookings agent).
  agent_mode: AgentMode | null
  summary: string | null
  duration_seconds: number | null
  // Plaintext caller ID (E.164); null for blocked/withheld callers or erased rows.
  caller_phone_e164: string | null
  analytics: CallAnalyticsSummary | null
  // Server-derived: a PMS reservation was attributed to this call's link send.
  booked: boolean
  // Orthogonal to `outcome`: the call ended forwarded to a human. The
  // department name is a write-time snapshot; null when the destination
  // matched no configured department (the row still reads as transferred).
  transferred: boolean
  transfer_department_name: string | null
  // Orthogonal to `outcome` and `transferred`: "cancelled" when a
  // reservation was cancelled on the call, "attempted" for any other
  // cancellation activity, null for none. `cancellation_needs_verification`
  // is its own flag — a call can cancel one reservation and leave another's
  // outcome unknown.
  cancellation_outcome: CancellationOutcome | null
  cancellation_status: CancellationStatus | null
  cancellation_needs_verification: boolean
  // The same three for changes to a reservation's dates or party. Optional
  // here and below: a backend without them has nothing to report.
  change_outcome?: ChangeOutcome | null
  change_status?: ChangeStatus | null
  change_needs_verification?: boolean
  // Set only when a `q` search matched the transcript: the excerpt around
  // the first spoken match. null for id/summary-only matches (speaker is
  // null when the match precedes any speaker label).
  match_snippet: CallSearchSnippet | null
  created_at: string
  updated_at: string
}

export type CallSearchSnippet = { speaker: "guest" | "agent" | null; text: string }

export type CallListPage = {
  items: CallListItem[]
  // With a search active the backend stops counting at a cap; `total_capped`
  // then means `total` is a lower bound ("1,000+") and more pages may exist.
  total: number
  total_capped: boolean
  limit: number
  offset: number
}

// Server-derived outcome buckets — must match `CallOutcome` in the backend's
// api/router.py (booked > link_sent > not_booked > not_bookable; unfinished
// analytics = pending). "booked" = PMS reservation attributed to the call.
export type CallOutcomeFilter =
  | "booked"
  | "link_sent"
  | "not_booked"
  | "not_bookable"
  | "pending"
  | InformationalOutcome // informational calls only

export type CallLine = "reservations" | "sales"
export type AgentMode = "bookings" | "informational"

// One entry of the closed list informational calls are classified into.
export type CallReason = { name: string; group: string; covers: string }
export type CallReasonsResponse = { version: string; reasons: CallReason[] }

// A call's cancellation activity, derived at end of call from the cancellation
// tools' results. Mirrors the backend's CancellationOutcome/CancellationStatus
// (schemas/call_records.py).
export type CancellationOutcome = "cancelled" | "attempted"
export type CancellationStatus =
  | "started"
  | "not_found"
  | "failed"
  | "needs_staff"
  | "eligible_not_completed"
  | "already_cancelled"
  | "outcome_unknown"
  | "cancelled"

// Call-log filter: `any` is either group; `needs_verification` is the
// independent unknown-outcome flag.
export type CancellationFilter = "cancelled" | "attempted" | "needs_verification" | "any"

// One reservation the call's cancellation flow touched. Mirrors
// CancellationAttemptSummary. `reason` is the tool's code, e.g.
// "active_cancellation_penalty" (needs_staff) or "tool_failure" /
// "no_result" / "outcome_unknown" (outcome_unknown).
export type CancellationAttempt = {
  confirmation_number: string | null
  status: CancellationStatus
  reason: string | null
  lookups: number
  cancellation_number: string | null
  check_in: string | null
  check_out: string | null
}

// A call's reservation-change activity, the counterpart of the cancellation
// types above (schemas/call_records.py).
export type ChangeOutcome = "changed" | "attempted"
export type ChangeStatus =
  | "started"
  | "not_found"
  | "failed"
  | "looked_up"
  | "unavailable"
  | "needs_staff"
  | "quoted"
  | "outcome_unknown"
  | "changed"
export type ChangeFilter = "changed" | "attempted" | "needs_verification" | "any"

export type ReservationChangeStay = {
  check_in: string | null
  check_out: string | null
  adults: number | null
  children: number | null
  // Decimal strings. The total with taxes is null when the PMS can't state it.
  total_before_tax: string | null
  total_with_taxes: string | null
}

// One change the caller asked for, oldest first. `new` is what the PMS stored
// only when the status is "changed" and nothing needs checking; otherwise it is
// what was asked for or quoted.
export type ReservationChange = {
  confirmation_number: string | null
  pms_reservation_id: string | null
  status: ChangeStatus
  reason: string | null
  needs_verification: boolean
  currency: string | null
  old: ReservationChangeStay | null
  new: ReservationChangeStay | null
}

// The structured intake a sales-line call produced — one per call, written
// mid-call by the submit_sales_inquiry tool. Mirrors the backend's
// SalesInquirySummary. `email_status` is the delivery to the hotel's sales
// mailbox: "failed" means the last send attempt did not go out and the
// reconcile job will retry; "gave_up" means it exhausted its retries — the
// row exists, a person has to forward it.
// A standard field names a concept, not a column: "headcount_text" and
// "guest_rooms_text" also fill their low/high pair, and "caller_full_name"
// fills both name columns.
export type SalesAnswerField = "custom" | "event_type" | "event_dates_text" | "alternate_dates_text" | "dates_flexible" | "headcount_text" | "needs_guest_rooms" | "guest_rooms_text" | "caller_full_name" | "caller_first_name" | "caller_last_name" | "company" | "callback_phone" | "email" | "budget_text" | "notes"
export type SalesGraphRoute = { id: string; target: string | null; condition: string | null; answer_from: string | null }
export type SalesGraphNode = {
  id: string; text: string; variable: string
  field: SalesAnswerField; position: { x: number; y: number }; routes: SalesGraphRoute[]
}
export type SalesGraphFlow = { version: 2; entry_id: string | null; nodes: SalesGraphNode[] }

export type SalesIntakeQuestion = { id: string; text: string }
export type SalesIntakeQuestionInput = { id?: string; text: string }
// One sales department inquiries can be routed to (Hotel.sales_departments).
// The intake picks one per inquiry from name + description; anything it
// can't place goes to the single `catch_all` department. `id` is server-
// minted and survives renames — echo it back on save, omit it for a new one.
export type SalesDepartment = {
  id: string
  name: string
  description: string
  to: string[]
  cc: string[]
  catch_all: boolean
}
export type SalesDepartmentInput = Omit<SalesDepartment, "id"> & { id?: string }
export type SalesInquiryCustomAnswer = {
  question_id: string
  question: string | null
  answer: string
  variable?: string | null
}

export type SalesInquiry = {
  answer_variables?: Record<string, string>
  custom_answers?: SalesInquiryCustomAnswer[]
  id: string
  // First + last joined for display; the parts ride alongside.
  caller_name: string | null
  caller_first_name?: string | null
  caller_last_name?: string | null
  company?: string | null
  // Strictly the number the caller asked for, or null when they gave none or
  // it couldn't be parsed. The caller id is always alongside so sales has a
  // second number to try; the two often match.
  callback_phone_e164: string | null
  caller_id_phone_e164: string | null
  email: string | null
  // Which intake the call took: a new event, or a caller following up with a
  // rep they already work with (event questions skipped; the rep's name as
  // the caller said it in `existing_contact_name`).
  inquiry_kind?: SalesInquiryKind
  existing_contact_name?: string | null
  // The caller's own words. Null when an existing-inquiry caller never named
  // the event, and after erasure.
  event_type: string | null
  // A fixed category assigned after the call from the transcript; null until
  // the classifier has run.
  event_category?: SalesEventCategory | null
  event_category_status?: "pending" | "complete" | "failed"
  event_dates_text: string | null
  // Backup dates in the caller's words; its own field, never merged into
  // event_dates_text.
  alternate_dates_text?: string | null
  event_start_date: string | null
  event_end_date: string | null
  dates_flexible: boolean | null
  // Party size: the caller's words plus the parsed low/high pair. A single
  // figure is stored in both bounds, so a range is simply min !== max.
  headcount_text: string | null
  headcount_min: number | null
  headcount_max: number | null
  needs_guest_rooms: boolean | null
  // Guest rooms (the room block): same shape as the party size.
  guest_rooms_text?: string | null
  guest_rooms_min?: number | null
  guest_rooms_max?: number | null
  // The caller's own words plus the post-call AI-estimated total-event range.
  // Money crosses the wire as decimal strings.
  budget_text: string | null
  estimated_budget_min: string | null
  estimated_budget_max: string | null
  budget_estimation_status: "pending" | "complete" | "failed"
  budget_estimated_at: string | null
  budget_estimation_model: string | null
  budget_estimation_prompt_version: string | null
  notes: string | null
  // The sales department it was routed to, as named when it was recorded.
  // Null on inquiries recorded before routing existed.
  department_id?: string | null
  department_name?: string | null
  // Recipients, each list ", "-joined.
  sent_to: string | null
  sent_cc?: string | null
  // "not_sent": a partial inquiry (source "recovered") — the call ended
  // before the intake finished, so no email was ever sent.
  email_status: "sending" | "sent" | "failed" | "gave_up" | "not_sent"
  email_error_class: string | null
  // What the provider reported after the send; null or absent = nothing yet,
  // never a failure. The error is a provider code.
  provider_delivery_status?: ProviderDeliveryStatus | null
  provider_delivery_error?: string | null
  sent_at: string | null
  created_at: string
  // "intake_tool" = recorded by the agent on the call. "recovered" = a
  // partial inquiry pulled from the transcript of a call that ended before
  // the intake finished; may be incomplete, regardless of email delivery.
  source?: SalesInquirySource
}
export type SalesInquirySource = "intake_tool" | "recovered"
export type SalesInquiryKind = "initial_inquiry" | "existing_inquiry"
export type SalesEventCategory =
  | "wedding"
  | "social_event"
  | "corporate_event"
  | "conference"
  | "group_room_block"
  | "other"
  | "not_specified"

// Aggregate counts behind the call-log stat tiles. Outcome buckets sum to
// total_calls; `transferred` is orthogonal. Mirrors CallStats in the backend's
// schemas/call_records.py.
export type CallStats = {
  total_calls: number
  booked: number
  link_sent: number
  not_booked: number
  not_bookable: number
  pending: number
  // Informational calls and their own outcome buckets (all 0 for a hotel
  // whose guest line takes bookings).
  informational_calls: number
  answered: number
  sent_to_staff: number
  transfer_not_completed: number
  not_fully_answered: number
  no_request: number
  not_analyzed: number
  knowledge_gaps: number
  transferred: number
  // Orthogonal cancellation counts; needs_verification overlaps both groups.
  cancelled: number
  cancellation_attempted: number
  cancellation_needs_verification: number
  changed?: number
  change_attempted?: number
  change_needs_verification?: number
  // Mean over calls with a recorded duration; null when there are none.
  avg_duration_seconds: number | null
}

export type ProviderDeliveryStatus = "delivered" | "complained" | "undelivered"

// A link the agent sent the caller during the call — a booking-engine deep
// link or a PMS card-hold pay link. Mirrors SentLinkSummary in the backend's
// schemas/call_records.py. `delivery_status` is the ledger's raw status
// ("sent" = the email/SMS provider accepted it).
export type SentLink = {
  kind: "booking_link" | "payment_link"
  url: string
  channel: "email" | "sms"
  recipient: string | null
  delivery_status: string
  // What the provider reported after the send; null or absent = nothing yet,
  // never a failure. The error is a provider code.
  provider_delivery_status?: ProviderDeliveryStatus | null
  provider_delivery_error?: string | null
  sent_at: string | null
  created_at: string
}

export type CallDetail = {
  id: string
  provider_call_id: string
  hotel_id: string | null
  line: CallLine
  transcript: string | null
  summary: string | null
  duration_seconds: number | null
  // Plaintext caller ID (E.164); null for blocked/withheld callers or erased rows.
  caller_phone_e164: string | null
  // Server-derived: a playable recording is stored for this call. Its storage
  // key is never exposed; audio is fetched by call_id through the authed proxy
  // below.
  has_recording: boolean
  // Sales-line calls only; null on reservations calls and on sales calls that
  // ended before the inquiry was submitted.
  sales_inquiry: SalesInquiry | null
  // Every link sent to the caller on this call, oldest first.
  sent_links: SentLink[]
  // What the caller asked. `answered` only on informational calls, and absent
  // on those analyzed before each question was marked.
  analytics: { questions_asked: (string | { question: string; answered?: boolean })[] | null } | null
  // Orthogonal to `outcome`: the call ended forwarded to a human.
  transferred: boolean
  transfer_department_name: string | null
  // Cancellation outcome (see CallListItem) plus one entry per reservation.
  // `cancellation_extraction_failed` = the call's history couldn't be read,
  // so a null outcome then says nothing about whether a cancellation happened.
  cancellation_outcome: CancellationOutcome | null
  cancellation_status: CancellationStatus | null
  cancellation_needs_verification: boolean
  cancellation_extraction_failed: boolean
  cancellation_attempts: CancellationAttempt[]
  // Likewise for reservation changes. The list is empty after an erasure, while
  // the outcome stays.
  change_outcome?: ChangeOutcome | null
  change_status?: ChangeStatus | null
  change_needs_verification?: boolean
  change_extraction_failed?: boolean
  reservation_changes?: ReservationChange[]
  created_at: string
  updated_at: string
}

export type CurrentUser = {
  user_id: string
  email: string
  role: string
  is_active: boolean
}

export type PersonaState = {
  content: string
  source: "override" | "disk"
  saved_at: string | null
}

export type PersonaHistoryEntry = {
  content: string
  saved_at: string
}

type CallMetricsBaseParams = {
  hotel_id: string
  min_duration_seconds?: number
}

// Inclusive hotel-local date window for the summary/breakdown endpoints. Omit
// both (or pass "" — withQuery drops it) for all time; the backend rejects a
// window with only one end.
type DateWindowParams = {
  start_date?: string
  end_date?: string
}

export function fetchCurrentUser(opts: Pick<Options, "signal"> = {}) {
  return api<CurrentUser>("/api/v1/me", opts)
}

export function fetchPersona(opts: Pick<Options, "signal"> = {}) {
  return api<PersonaState>("/api/v1/admin/persona", opts)
}

export function updatePersona(content: string) {
  return api<PersonaState>("/api/v1/admin/persona", {
    method: "POST",
    body: { content },
  })
}

export function clearPersona() {
  return api<PersonaState>("/api/v1/admin/persona", {
    method: "DELETE",
  })
}

export function fetchPersonaHistory(opts: Pick<Options, "signal"> = {}) {
  return api<PersonaHistoryEntry[]>("/api/v1/admin/persona/history", opts)
}

// ── Booking engine (dev pages) ──────────────────────────────────────────────

export type P3CheckoutUrlStyle = "rates_rooms_inline" | "trailing_rate_room"

export type P3Config = {
  base_url: string
  p3_hotel_id: string
  checkout_url_style: P3CheckoutUrlStyle
  default_child_bucket: number
  room_type_mappings: Record<string, string>
  rate_mappings: Record<string, string>
  addon_mappings: Record<string, string>
}

export type SynxisConfig = {
  base_url: string
  chain_id: string
  synxis_hotel_id: string
  currency: string
  locale: string
  // PMS id → Synxis code. Empty = passthrough of the PMS business codes;
  // non-empty = allowlist (unmapped ids omit the URL param — search-page link).
  room_type_mappings: Record<string, string>
  rate_mappings: Record<string, string>
}

// The shape of `config` depends on `booking_engine_provider`; each provider's
// editor narrows it.
export type BookingEngineConfig = P3Config | SynxisConfig

export type BookingEngineState = {
  hotel_id: string
  booking_engine_provider: string | null
  registered_providers: string[]
  is_active: boolean
  configurable: boolean
  config: Record<string, unknown> | null
  config_valid: boolean
  config_error: string | null
}

export type PmsCatalogRoomType = {
  room_type_id: string
  room_name: string
  // PMS business short code (e.g. StayNTouch `SK`); null when the PMS has none.
  room_code: string | null
}

export type PmsCatalogRate = {
  rate_id: string
  rate_name: string | null
  rate_code: string | null
}

export type BookingEnginePmsCatalog = {
  hotel_id: string
  pms_provider: string
  room_types: PmsCatalogRoomType[]
  rates: PmsCatalogRate[]
  rates_source: "availability_sample"
  sample_check_in: string | null
  sample_check_out: string | null
  rates_error: string | null
}

export type BookingEnginePreviewRequest = {
  config: Record<string, unknown>
  check_in: string
  check_out: string
  adults: number
  children: number
  // Synxis only — P3 is single-room.
  rooms?: number
  room_type_id: string
  // Required by P3, ignored by Synxis.
  rate_id?: string
  addon_selections?: Array<{ addon_id: string; quantity: number }>
}

export function fetchBookingEngineState(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<BookingEngineState>(
    `/api/v1/admin/hotels/${hotelId}/booking-engine`,
    opts,
  )
}

export function fetchBookingEnginePmsCatalog(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<BookingEnginePmsCatalog>(
    `/api/v1/admin/hotels/${hotelId}/booking-engine/pms-catalog`,
    opts,
  )
}

export function updateBookingEngineConfig(
  hotelId: string,
  config: BookingEngineConfig,
) {
  return api<BookingEngineState>(`/api/v1/admin/hotels/${hotelId}/booking-engine`, {
    method: "PUT",
    body: config,
  })
}

export function previewBookingEngineLink(
  hotelId: string,
  body: BookingEnginePreviewRequest,
) {
  return api<{ url: string }>(
    `/api/v1/admin/hotels/${hotelId}/booking-engine/preview-link`,
    { method: "POST", body },
  )
}

// ── User hotel access (dev pages) ───────────────────────────────────────────

export type AdminHotelListItem = {
  hotel_id: string
  display_name: string
  pms_provider: string
  is_active: boolean
  // The organization (management company) the hotel belongs to, if any.
  organization_id: string | null
}

// ── Organizations (management companies / portfolios) ───────────────────────
// A named group of hotels. Membership is set from the hotel side
// (platform settings → Organization); users are granted the org as a unit and
// see every hotel in it at request time — nothing is copied per hotel.
export type Organization = {
  organization_id: string
  display_name: string
  hotel_count: number
  created_at: string
}

export function fetchOrganizations(opts: Pick<Options, "signal"> = {}) {
  return api<Organization[]>("/api/v1/admin/organizations", opts)
}

export function createOrganization(body: { organization_id: string; display_name: string }) {
  return api<Organization>("/api/v1/admin/organizations", { method: "POST", body })
}

export function renameOrganization(organizationId: string, display_name: string) {
  return api<Organization>(`/api/v1/admin/organizations/${encodeURIComponent(organizationId)}`, {
    method: "PATCH",
    body: { display_name },
  })
}

export type UserGrantedHotel = {
  hotel_id: string
  display_name: string
  granted_at: string
}

export type UserGrantedOrganization = {
  organization_id: string
  display_name: string
  granted_at: string
}

export type UserAccessItem = {
  user_id: string
  auth_subject: string
  email: string
  role: string
  is_active: boolean
  // Direct per-hotel grants only; org grants are listed separately and are
  // never expanded into this list.
  hotels: UserGrantedHotel[]
  organizations: UserGrantedOrganization[]
}

export function fetchAdminHotels(opts: Pick<Options, "signal"> = {}) {
  return api<AdminHotelListItem[]>("/api/v1/admin/hotels", opts)
}

// ── Hotel detail + settings (Settings page) ─────────────────────────────────

// Full per-hotel row returned by GET /admin/hotels/{id}. The Settings page
// reads this to populate every backed field; mirrors the backend `HotelDetail`
// schema (only the fields the UI touches are typed here).
export type HotelDetail = {
  hotel_id: string
  // Where this hotel's sales leads are forwarded. Holds no secret; null =
  // nowhere. Platform admins edit it (PATCH platform-settings).
  lead_delivery?: LeadDeliveryConfig | null
  display_name: string
  timezone: string
  // Organization membership. Platform-admin only; null = independent hotel.
  organization_id: string | null
  pms_provider: string
  booking_engine_provider: string | null
  agent_name: string | null
  first_message: string | null
  email_from: string | null
  sales_email_from: string | null
  preferred_rate_code: string | null
  commission_rate_basis_points: number
  currency: string
  max_call_minutes: number | null
  // E.164 inbound DID callers dial to reach this hotel. Platform-admin only.
  inbound_phone_number: string | null
  // E.164 number the AI agent answers on for the reservations line. Calls
  // arrive over the LiveKit SIP trunk and are matched to a hotel + line by the
  // number dialed, so one number belongs to one line of one hotel (the backend
  // 409s a number another hotel holds). Can differ from inbound_phone_number
  // when the hotel forwards its own line to us. Platform-admin only; null =
  // no calls reach this hotel's reservations agent.
  agent_phone_number: string | null
  // Twilio sender (E.164) for outbound guest SMS. Its presence is what turns
  // on the text-or-email choice for booking-link delivery; null = email only.
  // Platform-admin only.
  twilio_from_number: string | null
  // Sales intake line — the hotel's second agent number (the sales department's
  // no-answer forward). Platform-admin only. Enabling requires a department and
  // sales_agent_phone_number, which must differ from agent_phone_number (422).
  sales_line_enabled: boolean
  sales_agent_phone_number: string | null
  // Whether the sales email links to the call's recording. Platform-admin only.
  sales_recording_link_enabled: boolean
  // Where inquiries are emailed, per department. Operator-editable.
  sales_departments: SalesDepartment[]
  // The hotel's sales team as plain name tags — who follow-up activity is
  // attributed to. Operator-editable, unlike the sales-line fields above.
  sales_rep_names: string[]
  // Check-in date ranges on which the agent neither cancels nor changes a
  // reservation (any PMS). Operator-editable. `_invalid`: the stored value is
  // unreadable, so the agent treats every arrival as blocked until it is saved.
  self_service_blocked_dates?: SelfServiceBlockedDates[]
  self_service_blocked_dates_invalid?: boolean
  // The hotel's own numbers to ignore as caller IDs (a phone-system trunk
  // that forwarded calls show). Operator-editable, stored E.164. The
  // automatic list is the hotel's numbers already on file — read-only.
  sales_ignored_caller_numbers?: string[]
  sales_automatic_ignored_numbers?: string[]
  sales_intake_flow?: SalesGraphFlow | null
  sales_intake_graph?: SalesGraphFlow | null
  sales_intake_recommended_graph?: SalesGraphFlow | null
  sales_intake_questions?: SalesIntakeQuestion[]
  // The sales line's own opener (null = the template) and the template
  // rendered for this hotel. Operator-editable via Agent Configuration.
  sales_first_message: string | null
  sales_first_message_default?: string
  // The optional after-hours opener; null = never configured.
  sales_after_hours?: SalesAfterHours | null
  // The follow-up reminder setting in effect (off when the hotel never
  // saved one). Null with `sales_follow_up_reminder_invalid` = the
  // stored value cannot be read, so no reminders go out until it is saved.
  sales_follow_up_reminder?: SalesFollowUpReminder | null
  sales_follow_up_reminder_invalid?: boolean
  // Which products the hotel bought. Platform-admin only.
  lines?: HotelLines
  pms_webhook_last_received_at: string | null
  is_active: boolean
  // Which completion path the hotel uses. Platform-admin only.
  reservation_flow?: ReservationFlow
  // Informational-only mode: the reservations line answers questions and
  // transfers, with no booking, cancellation or change tools. Platform-admin only.
  informational_only?: boolean
  // Provider-specific booking-engine parameterisation (Synxis/P3 shapes).
  booking_engine_config?: Record<string, unknown> | null
  // Non-secret per-hotel PMS behaviour settings (never credentials).
  pms_config?: Record<string, unknown> | null
  // Returned inline so the agent-config editor hydrates in one round-trip.
  transfer_departments?: TransferDepartmentRow[]
}

export type ReservationFlow = "booking_engine_link" | "pms_payment_link"

// Read shape of one transfer destination (returned inline on HotelDetail and
// from GET /transfer-departments).
export type TransferDepartmentRow = {
  department_id: string
  name: string
  phone_number: string
  routing_rules: string
  position: number
  is_default: boolean
  sales_line_transfer: boolean
}

// Write shape — the bulk PUT replaces the whole list; the server assigns
// `position` from the array order.
export type TransferDepartmentInput = {
  name: string
  phone_number: string
  routing_rules: string
  is_default: boolean
  sales_line_transfer: boolean
}

export function fetchTransferDepartments(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<TransferDepartmentRow[]>(
    `/api/v1/admin/hotels/${hotelId}/transfer-departments`,
    opts,
  )
}

export function replaceTransferDepartments(
  hotelId: string,
  departments: TransferDepartmentInput[],
) {
  return api<TransferDepartmentRow[]>(
    `/api/v1/admin/hotels/${hotelId}/transfer-departments`,
    { method: "PUT", body: { departments } },
  )
}

// ── Hotel creation (the setup wizard's first step) ──────────────────────────
// Mirrors the backend `HotelCreate`. The wizard always creates INACTIVE and
// activates from the review step once every blocking step is done.
export type HotelCreateBody = {
  hotel_id: string
  display_name: string
  timezone: string
  currency: string
  agent_name?: string | null
  first_message?: string | null
  sales_first_message?: string | null
  pms_provider: string
  booking_engine_provider?: string | null
  booking_engine_config?: Record<string, unknown> | null
  email_from?: string | null
  sales_email_from?: string | null
  preferred_rate_code?: string | null
  max_call_minutes?: number | null
  commission_rate_basis_points: number
  is_active: boolean
  // At least one destination is required at creation time — the voice agent
  // must always have somewhere to transfer a caller it can't help.
  departments: TransferDepartmentInput[]
}

export function createHotel(body: HotelCreateBody) {
  return api<HotelDetail>("/api/v1/admin/hotels", { method: "POST", body })
}

// ── PMS credentials (setup wizard) ──────────────────────────────────────────
// The backend never returns stored values — only which field names are set.
export type PmsCredentialsState = {
  hotel_id: string
  pms_provider: string
  configured: boolean
  fields_set: string[]
}

export type PmsCredentialsTestResult = {
  ok: boolean
  message: string
  checked_at: string
}

export function fetchPmsCredentials(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<PmsCredentialsState>(
    `/api/v1/admin/hotels/${hotelId}/pms-credentials`,
    opts,
  )
}

// FULL replace — send every field the provider needs, not a patch.
export function updatePmsCredentials(
  hotelId: string,
  credentials: Record<string, unknown>,
) {
  return api<PmsCredentialsState>(
    `/api/v1/admin/hotels/${hotelId}/pms-credentials`,
    { method: "PUT", body: { credentials } },
  )
}

export function testPmsCredentials(hotelId: string) {
  return api<PmsCredentialsTestResult>(
    `/api/v1/admin/hotels/${hotelId}/pms-credentials/test`,
    { method: "POST" },
  )
}

// ── Setup status (setup wizard) ─────────────────────────────────────────────
// Server-computed per-step completion. The wizard is resumable because every
// step persists through an ordinary endpoint and this is the read-back.
export type SetupStepKey =
  | "identity"
  | "lines"
  | "pms"
  | "catalog"
  | "reservation_flow"
  | "delivery"
  | "sales"
  | "persona"
  | "knowledge"
  | "telephony"
  | "access"

export type SetupStepStatus = "done" | "skipped" | "incomplete" | "not_applicable"

export type SetupStep = {
  key: SetupStepKey
  status: SetupStepStatus
  // Blocking steps must be done (or skipped, where the backend allows it)
  // before the hotel can be activated.
  blocking: boolean
  detail: string | null
}

// Work that happens outside this app (Twilio console, LiveKit, StayNTouch
// portal, …). Rendered verbatim: `key` is backend-defined and only a React key,
// and `url_hint` is either a link or a value to copy (e.g. a `sip:` address).
export type SetupExternalTask = {
  key: string
  title: string
  detail: string
  url_hint: string | null
}

// The sales line's second opener, for calls outside the hotel's business
// hours. Times are "HH:MM" on the hotel's local clock (the end is outside
// business hours); days are 0 = Monday to 6 = Sunday.
export type SalesAfterHours = {
  enabled: boolean
  message: string
  business_start: string
  business_end: string
  business_days: number[]
}

// When the sales team is emailed a reminder about an inquiry still at
// "Not started". Hours are calendar hours. `max_reminders` is how many one
// inquiry can get (1 to 3); null means one every `repeat_every_hours` until
// someone logs an outcome.
export type SalesFollowUpReminder = {
  enabled: boolean
  first_after_hours: number
  max_reminders: 1 | 2 | 3 | null
  repeat_every_hours: number
}

// The TEMPLATE opening each line speaks while its own column is empty,
// rendered server-side from the hotel's current display_name + agent_name.
// `reservations` backs `Hotel.first_message`, `sales` backs
// `Hotel.sales_first_message`; both columns are editable per hotel, so these
// are for prefill only. Optional until the backend change lands.
export type FirstMessageDefaults = {
  reservations: string
  sales: string
}

export type SetupStatus = {
  hotel_id: string
  is_active: boolean
  setup_progress: Record<string, string>
  steps: SetupStep[]
  external_tasks: SetupExternalTask[]
  can_activate: boolean
  blockers: string[]
  first_message_defaults?: FirstMessageDefaults
}

// Which inbound lines the hotel runs — `hotels.lines`. Chosen on the identity
// step (it decides which later steps apply); the setup-progress PATCH writes it.
export type LinesMode = HotelLines

export function fetchHotelSetup(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<SetupStatus>(`/api/v1/admin/hotels/${hotelId}/setup`, opts)
}

export function patchSetupProgress(
  hotelId: string,
  body: { step?: SetupStepKey; status?: "done" | "skipped"; lines_mode?: LinesMode },
) {
  return api<SetupStatus>(`/api/v1/admin/hotels/${hotelId}/setup-progress`, {
    method: "PATCH",
    body,
  })
}

// ── Knowledge base ──────────────────────────────────────────────────────────
export type HotelKnowledgeEntry = {
  topic: string
  content: string
  // The editor's own section object, round-tripped verbatim (see
  // lib/knowledge-serialize.ts). Opaque to this layer.
  structured_content: unknown
  sort_order: number
}

export type HotelKnowledge = {
  entries: HotelKnowledgeEntry[]
  // Names the stored version these entries are. Null from a backend that
  // doesn't send one; saves are then not checked against it.
  revision: string | null
}

async function knowledgeRequest(hotelId: string, opts: Options): Promise<HotelKnowledge> {
  const { data, headers } = await apiWithHeaders<HotelKnowledgeEntry[]>(
    `/api/v1/admin/hotels/${hotelId}/knowledge`,
    opts,
  )
  return { entries: data, revision: headers.get("X-Knowledge-Revision") }
}

export function fetchHotelKnowledge(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return knowledgeRequest(hotelId, opts)
}

// `revision` is the one the entries were edited from, never one fetched just
// for the save: a 409 then means someone else saved in between.
export function replaceHotelKnowledge(
  hotelId: string,
  entries: HotelKnowledgeEntry[],
  revision: string | null,
) {
  return knowledgeRequest(hotelId, {
    method: "PUT",
    body: revision === null ? { entries } : { entries, revision },
  })
}

// ── Room types (wizard's catalog step) ──────────────────────────────────────
export type HotelRoomTypeRow = {
  room_type_id: string
  room_name: string
  cached_description: string | null
  operator_description: string | null
  image_url: string | null
  max_occupancy: number
}

export type HotelRoomTypeList = {
  hotel_id: string
  pms_provider: string
  supported: boolean
  message: string | null
  rooms: HotelRoomTypeRow[]
}

export function fetchHotelRoomTypes(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<HotelRoomTypeList>(`/api/v1/admin/hotels/${hotelId}/room-types`, opts)
}

// Operator-safe partial update (PUT /admin/hotels/{id}). Only send changed keys.
export type HotelOperatorUpdate = {
  display_name?: string
  timezone?: string
  agent_name?: string | null
  first_message?: string | null
  preferred_rate_code?: string | null
  max_call_minutes?: number | null
  // Full RFC 5322 sender ("Name <addr@domain>" or bare address). The settings
  // page composes this from the Sender Name + Email Address fields. The
  // backend 422s an operator PUT that changes either sender; only platform
  // admins send them.
  email_from?: string | null
  sales_email_from?: string | null
  // Replaces the whole list. Normalized server-side (trimmed, blanks dropped,
  // case-insensitively de-duplicated, max 50).
  sales_rep_names?: string[]
  // Replaces the whole list (max 50). Both dates are included.
  self_service_blocked_dates?: SelfServiceBlockedDates[]
  // Replaces the whole list. Normalized server-side to E.164; an invalid
  // number is refused with a 422 naming it.
  sales_ignored_caller_numbers?: string[]
  sales_intake_flow?: SalesGraphFlow | null
  sales_intake_graph?: SalesGraphFlow | null
  sales_intake_recommended_graph?: SalesGraphFlow | null
  sales_intake_questions?: SalesIntakeQuestionInput[]
  // Replaces the whole list. A non-empty list needs exactly one catch_all;
  // an empty one is refused while the sales line is on.
  sales_departments?: SalesDepartmentInput[]
  // Blank clears back to the shared template.
  sales_first_message?: string | null
  sales_after_hours?: SalesAfterHours | null
  // Full replace. Null goes back to the default (on, 48 hours, once).
  sales_follow_up_reminder?: SalesFollowUpReminder | null
}

// Platform-admin-only partial update (PATCH /admin/hotels/{id}/platform-settings).
export type HotelPlatformUpdate = {
  // An existing organization id, or null/"" to make the hotel independent.
  organization_id?: string | null
  inbound_phone_number?: string | null
  // E.164; normalized server-side. 409 when another hotel holds the number,
  // 422 when both lines are given the same one.
  agent_phone_number?: string | null
  twilio_from_number?: string | null
  // Enabling requires sales_agent_phone_number (already saved, or in this
  // same PATCH).
  sales_line_enabled?: boolean
  sales_recording_link_enabled?: boolean
  sales_agent_phone_number?: string | null
  // Validated with the sales-line fields: the line can only be on for
  // "sales" | "both", so the two travel in one PATCH on launch day.
  lines?: HotelLines
  booking_engine_provider?: string | null
  booking_engine_config?: Record<string, unknown> | null
  // The PMS connector. Accepted ONLY while the hotel is inactive — a live
  // hotel's holds and attribution reference reservations inside its current
  // PMS, so the backend 422s a change. Switching discards the stored
  // credentials and the hotel's cached PMS catalog.
  pms_provider?: string
  // One key of pms_config, set on its own; null removes it.
  reservation_source_code?: string | null
  // Non-secret PMS behaviour settings. Replaces the whole document.
  pms_config?: Record<string, unknown> | null
  reservation_flow?: ReservationFlow
  // Turning this off on an active hotel is refused (422) unless the PMS
  // credentials and booking engine it then needs are in place.
  informational_only?: boolean
  is_active?: boolean
  commission_rate_basis_points?: number
  // Full replace; null removes it. Editing the destination pauses waiting
  // deliveries for review.
  lead_delivery?: LeadDeliveryConfig | null
}

// Base URL of the FastAPI backend, used to render the exact webhook URL an
// operator pastes into StayNTouch. Empty when unconfigured.
export function apiBaseUrl(): string {
  return env.apiUrl.replace(/\/$/, "")
}

export function fetchHotelDetail(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<HotelDetail>(`/api/v1/admin/hotels/${hotelId}`, opts)
}

// One range of check-in dates (ISO, both ends included) the agent will not
// cancel or change. `note` is for staff and is never spoken.
export type SelfServiceBlockedDates = {
  check_in_from: string
  check_in_through: string
  note?: string | null
}

export function updateHotelOperatorSettings(
  hotelId: string,
  body: HotelOperatorUpdate,
) {
  return api<HotelDetail>(`/api/v1/admin/hotels/${hotelId}`, {
    method: "PUT",
    body,
  })
}

export function updateHotelPlatformSettings(
  hotelId: string,
  body: HotelPlatformUpdate,
) {
  return api<HotelDetail>(`/api/v1/admin/hotels/${hotelId}/platform-settings`, {
    method: "PATCH",
    body,
  })
}

// Per-hotel sales lead delivery (Salesforce Web-to-Lead).
export type LeadDeliveryExtraField = { name: string; value: string }
export type LeadDeliveryConfig = {
  provider: "salesforce_web_to_lead"
  enabled: boolean
  org_id: string
  lead_source: string
  // Salesforce custom field IDs only, e.g. Property / Company.
  extra_fields: LeadDeliveryExtraField[]
}
export type LeadDeliveryStatus = "pending" | "sending" | "submitted" | "failed" | "gave_up" | "needs_review" | "skipped"
// What authorized hotel users see. "submitted" means Salesforce received the
// request, never that a lead was created: Web-to-Lead cannot confirm that.
export type LeadDeliveryState = {
  provider: string
  // From the delivery itself, so history keeps its label if the hotel moves on.
  provider_label: string
  status: LeadDeliveryStatus
  reason: string | null
  submitted_at: string | null
  next_attempt_at: string | null
  updated_at: string | null
  // Platform-admin diagnostics and retry. Null on a superseded submission.
  delivery_id: string | null
}
export type LeadDeliveryAttempt = {
  id: string
  attempt_number: number
  started_at: string
  finished_at: string | null
  outcome: "submitted" | "definitely_not_sent" | "failed" | "unknown"
  error_class: string | null
  destination_ref: string
}
export type LeadDeliveryDiagnostics = LeadDeliveryState & {
  id: string
  provider_call_id: string
  sales_inquiry_id: string | null
  destination: Record<string, unknown>
  send_attempts: number
  processing_failures: number
  processing_error_class: string | null
  has_late_submission: boolean
  attempts: LeadDeliveryAttempt[]
}
export type LeadDeliveryTestPreview = {
  test_id: string
  destination_fingerprint: string
  provider: string
  fields: Record<string, string>
}
export type LeadDeliveryTestResult = { status: "submitted" | "failed"; reason: string | null }

export function fetchLeadDeliveryTestPreview(hotelId: string) {
  return api<LeadDeliveryTestPreview>(`/api/v1/admin/hotels/${encodeURIComponent(hotelId)}/lead-delivery/test-preview`)
}
export function sendLeadDeliveryTest(
  hotelId: string,
  body: Pick<LeadDeliveryTestPreview, "test_id" | "destination_fingerprint">,
) {
  return api<LeadDeliveryTestResult>(`/api/v1/admin/hotels/${encodeURIComponent(hotelId)}/lead-delivery/test`, {
    method: "POST",
    body,
  })
}
export function fetchLeadDeliveryDiagnostics(hotelId: string, deliveryId: string) {
  return api<LeadDeliveryDiagnostics>(
    `/api/v1/admin/hotels/${encodeURIComponent(hotelId)}/sales-lead-deliveries/${encodeURIComponent(deliveryId)}`,
  )
}
export function retryLeadDelivery(hotelId: string, deliveryId: string) {
  return api<LeadDeliveryDiagnostics>(
    `/api/v1/admin/hotels/${encodeURIComponent(hotelId)}/sales-lead-deliveries/${encodeURIComponent(deliveryId)}/retry`,
    { method: "POST" },
  )
}

export type OperaCancellationCatalogItem = {
  code: string
  description: string | null
  group_code: string | null
  inactive: boolean
}

export type OperaCancellationConfig = {
  reason_code: string
  allowed_source_codes: Record<string, string>
  allowed_guarantee_codes: string[]
  catalog_verified_at: string
}

export type OperaCancellationSetup = {
  saved: OperaCancellationConfig | null
  ready: boolean
  validation_errors: string[]
  catalogs: {
    reasons: OperaCancellationCatalogItem[]
    sources: OperaCancellationCatalogItem[]
    guarantees: OperaCancellationCatalogItem[]
  }
}

export type OperaCancellationSetupUpdate = {
  reason_code: string
  allowed_source_codes: string[]
  allowed_guarantee_codes: string[]
}

export function fetchOperaCancellationSetup(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<OperaCancellationSetup>(
    `/api/v1/admin/hotels/${hotelId}/opera-cancellation/setup`,
    opts,
  )
}

export function saveOperaCancellationSetup(
  hotelId: string,
  body: OperaCancellationSetupUpdate,
) {
  return api<OperaCancellationSetup>(
    `/api/v1/admin/hotels/${hotelId}/opera-cancellation/setup`,
    { method: "PUT", body },
  )
}

export function disableOperaCancellation(hotelId: string) {
  return api<{ status: "disabled"; hotel_id: string }>(
    `/api/v1/admin/hotels/${hotelId}/opera-cancellation/setup`,
    { method: "DELETE" },
  )
}

// Self-service reservation changes (dates and guest count today; room type later).
// Same live OPERA catalogs as cancellation — the reason list is unused here.
export type ReservationChangeKind = "dates" | "guests" | "room_type"

export type OperaReservationChangeConfig = {
  allowed_changes: ReservationChangeKind[]
  allowed_source_codes: Record<string, string>
  allowed_guarantee_codes: string[]
  catalog_verified_at: string
}

export type OperaReservationChangeSetup = {
  saved: OperaReservationChangeConfig | null
  ready: boolean
  validation_errors: string[]
  catalogs: OperaCancellationSetup["catalogs"]
}

export type OperaReservationChangeSetupUpdate = {
  allowed_changes: ReservationChangeKind[]
  allowed_source_codes: string[]
  allowed_guarantee_codes: string[]
}

export function fetchOperaReservationChangeSetup(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<OperaReservationChangeSetup>(
    `/api/v1/admin/hotels/${hotelId}/opera-reservation-changes/setup`,
    opts,
  )
}

export function saveOperaReservationChangeSetup(
  hotelId: string,
  body: OperaReservationChangeSetupUpdate,
) {
  return api<OperaReservationChangeSetup>(
    `/api/v1/admin/hotels/${hotelId}/opera-reservation-changes/setup`,
    { method: "PUT", body },
  )
}

export function disableOperaReservationChanges(hotelId: string) {
  return api<{ status: "disabled"; hotel_id: string }>(
    `/api/v1/admin/hotels/${hotelId}/opera-reservation-changes/setup`,
    { method: "DELETE" },
  )
}

export type StaynTouchCancellationCatalogItem = {
  id: number
  label: string
  description: string | null
  active: boolean
}

export type StaynTouchCancellationConfig = {
  allowed_origins: { id: number; name: string }[]
  allowed_sources: { id: number; code: string }[]
  catalog_verified_at: string
}

export type StaynTouchCancellationSetup = {
  saved: StaynTouchCancellationConfig | null
  ready: boolean
  validation_errors: string[]
  catalogs: {
    origins: StaynTouchCancellationCatalogItem[]
    sources: StaynTouchCancellationCatalogItem[]
  }
}

export type StaynTouchCancellationSetupUpdate = {
  allowed_origin_ids: number[]
  allowed_source_ids: number[]
}

export function fetchStaynTouchCancellationSetup(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<StaynTouchCancellationSetup>(
    `/api/v1/admin/hotels/${hotelId}/stayntouch-cancellation/setup`,
    opts,
  )
}

export function saveStaynTouchCancellationSetup(
  hotelId: string,
  body: StaynTouchCancellationSetupUpdate,
) {
  return api<StaynTouchCancellationSetup>(
    `/api/v1/admin/hotels/${hotelId}/stayntouch-cancellation/setup`,
    { method: "PUT", body },
  )
}

export function disableStaynTouchCancellation(hotelId: string) {
  return api<{ status: "disabled"; hotel_id: string }>(
    `/api/v1/admin/hotels/${hotelId}/stayntouch-cancellation/setup`,
    { method: "DELETE" },
  )
}

export type CloudbedsSourceCatalogItem = {
  id: string
  name: string
  third_party: boolean
  active: boolean
}

/** Who decides whether a reservation is free to cancel: the Smart Policy
 * attached to it in Cloudbeds, or the deadline typed in Settings. */
export type CloudbedsPolicyMode = "smart" | "legacy"

export type CloudbedsCancellationConfig = {
  policy_mode: CloudbedsPolicyMode
  phone_cancellation: boolean
  policy_details: string
  allowed_sources: { id: string; name: string }[]
  allowed_rate_ids: string[]
  /** `legacy` only; null for `smart`. */
  free_until_days_before_arrival: number | null
  free_until_time: string | null
  catalog_verified_at: string
}

export type CloudbedsCancellationSetup = {
  saved: CloudbedsCancellationConfig | null
  ready: boolean
  validation_errors: string[]
  catalogs: { sources: CloudbedsSourceCatalogItem[] }
  deposit_policy: string
  /** Old hand-written wording; the next save replaces it. */
  legacy_cancel_policy: string
}

/** The server refuses a typed deadline or details together with `smart`. */
export type CloudbedsCancellationSetupUpdate = {
  phone_cancellation: boolean
  deposit_policy: string
  allowed_source_ids: string[]
  allowed_rate_ids: string[]
} & (
  | { policy_mode: "smart" }
  | {
      policy_mode: "legacy"
      free_until_days_before_arrival: number
      free_until_time: string
      policy_details: string
    }
)

export function fetchCloudbedsCancellationSetup(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<CloudbedsCancellationSetup>(
    `/api/v1/admin/hotels/${hotelId}/cloudbeds-cancellation/setup`,
    opts,
  )
}

export function saveCloudbedsCancellationSetup(
  hotelId: string,
  body: CloudbedsCancellationSetupUpdate,
) {
  return api<CloudbedsCancellationSetup>(
    `/api/v1/admin/hotels/${hotelId}/cloudbeds-cancellation/setup`,
    { method: "PUT", body },
  )
}

export function removeCloudbedsCancellation(hotelId: string) {
  return api<{ status: "disabled"; hotel_id: string }>(
    `/api/v1/admin/hotels/${hotelId}/cloudbeds-cancellation/setup`,
    { method: "DELETE" },
  )
}

export type CloudbedsReservationChangeConfig = {
  allowed_changes: ReservationChangeKind[]
  allowed_sources: { id: string; name: string }[]
  allowed_rate_ids: string[]
  catalog_verified_at: string
}

export type CloudbedsReservationChangeSetup = {
  saved: CloudbedsReservationChangeConfig | null
  ready: boolean
  validation_errors: string[]
  catalogs: { sources: CloudbedsSourceCatalogItem[] }
  // Without the hotel's cancellation rule no change may give up nights.
  cancellation_rule_saved: boolean
}

export type CloudbedsReservationChangeSetupUpdate = {
  allowed_changes: ReservationChangeKind[]
  allowed_source_ids: string[]
  allowed_rate_ids: string[]
}

export function fetchCloudbedsReservationChangeSetup(
  hotelId: string,
  opts: Pick<Options, "signal"> = {},
) {
  return api<CloudbedsReservationChangeSetup>(
    `/api/v1/admin/hotels/${hotelId}/cloudbeds-reservation-changes/setup`,
    opts,
  )
}

export function saveCloudbedsReservationChangeSetup(
  hotelId: string,
  body: CloudbedsReservationChangeSetupUpdate,
) {
  return api<CloudbedsReservationChangeSetup>(
    `/api/v1/admin/hotels/${hotelId}/cloudbeds-reservation-changes/setup`,
    { method: "PUT", body },
  )
}

export function disableCloudbedsReservationChanges(hotelId: string) {
  return api<{ status: "disabled"; hotel_id: string }>(
    `/api/v1/admin/hotels/${hotelId}/cloudbeds-reservation-changes/setup`,
    { method: "DELETE" },
  )
}

export function fetchAdminUsers(opts: Pick<Options, "signal"> = {}) {
  return api<UserAccessItem[]>("/api/v1/admin/users", opts)
}

export function grantUserHotelAccess(body: {
  auth_subject: string
  email: string
  hotel_id: string
}) {
  return api<UserAccessItem>("/api/v1/admin/users/grants", {
    method: "POST",
    body,
  })
}

export function updateUserRole(userId: string, role: "operator" | "platform_admin") {
  return api<UserAccessItem>(`/api/v1/admin/users/${userId}/role`, {
    method: "PATCH",
    body: { role },
  })
}

export function revokeUserHotelAccess(userId: string, hotelId: string) {
  return api<UserAccessItem>(`/api/v1/admin/users/${userId}/grants/${hotelId}`, {
    method: "DELETE",
  })
}

export function grantUserOrganizationAccess(body: {
  auth_subject: string
  email: string
  organization_id: string
}) {
  return api<UserAccessItem>("/api/v1/admin/users/org-grants", {
    method: "POST",
    body,
  })
}

export function revokeUserOrganizationAccess(userId: string, organizationId: string) {
  return api<UserAccessItem>(
    `/api/v1/admin/users/${userId}/org-grants/${encodeURIComponent(organizationId)}`,
    { method: "DELETE" },
  )
}

export function deleteUser(userId: string) {
  return api<void>(`/api/v1/admin/users/${userId}`, {
    method: "DELETE",
    parseJson: false,
  })
}

// ── User invitations (Clerk-emailed sign-up flow) ───────────────────────────

export type UserInvitationResult = {
  invitation_id: string
  email: string
  status: string
  renewed: boolean
  role: "operator" | "platform_admin"
  hotel_ids: string[]
  organization_ids: string[]
}

export type PendingInvitation = {
  invitation_id: string
  email: string
  status: string
  created_at: string | null
  role: "operator" | "platform_admin" | null
  hotel_ids: string[]
  organization_ids: string[]
}

// Invite a new user by email. Clerk emails them a sign-up link; the role +
// hotel / organization access are applied automatically when they finish
// signing up.
export function inviteUser(body: {
  email: string
  role: "operator" | "platform_admin"
  hotel_ids: string[]
  organization_ids: string[]
}) {
  return api<UserInvitationResult>("/api/v1/admin/users/invitations", {
    method: "POST",
    body,
  })
}

export function fetchPendingInvitations(opts: Pick<Options, "signal"> = {}) {
  return api<PendingInvitation[]>("/api/v1/admin/users/invitations", opts)
}

export function revokeInvitation(invitationId: string) {
  return api<void>(`/api/v1/admin/users/invitations/${invitationId}`, {
    method: "DELETE",
    parseJson: false,
  })
}

// `hotel_id` may be several hotels (the portfolio view): the backend spans
// them all, and a calendar date means that local date at EACH hotel.
export function fetchCalls(
  params: {
    hotel_id: string | string[]
    limit?: number
    offset?: number
    outcome?: CallOutcomeFilter
    not_booked_reason?: string
    not_booked_subcategory?: string
    date_from?: string
    date_to?: string
    // One box: a call id fragment, or words said on the call (transcript or
    // summary, case-insensitive substring; under 3 characters matches ids only).
    q?: string
    line?: CallLine
    // Guest-line calls by the agent that answered them.
    agent_mode?: AgentMode
    // Informational calls where this (or, given several, any of them) was one
    // of the reasons.
    call_reason?: string | string[]
    // Informational calls where the agent answered at least one question,
    // whatever the outcome.
    questions_answered?: boolean
    knowledge_gap?: boolean
    // The calls behind one KB suggestion, or only those it sent to staff.
    kb_suggestion_id?: string
    kb_led_to_transfer?: boolean
    // Narrows within whatever outcome filter is set (a transferred call keeps
    // its own outcome bucket); omit for both.
    transferred?: boolean
    // Only calls sent to this transfer department, by its name at the time.
    transfer_department?: string
    // Likewise narrows within the outcome / transfer filters.
    cancellation?: CancellationFilter
    change?: ChangeFilter
  },
  opts: Pick<Options, "signal"> = {},
) {
  return api<CallListPage>(withQuery("/api/v1/calls", params), opts)
}

// The call log's department filter: current transfer departments, then any
// renamed or deleted one that calls were sent to.
export function fetchCallDepartments(
  params: { hotel_id: string | string[] },
  opts: Pick<Options, "signal"> = {},
) {
  return api<string[]>(withQuery("/api/v1/calls/departments", params), opts)
}

// Honors hotel + date range only: the backend ignores outcome / transfer /
// cancellation / reason filters so a rate never collapses to 100% when its bucket is selected.
export function fetchCallStats(
  params: {
    hotel_id: string | string[]
    date_from?: string
    date_to?: string
    // Omitted = the reservations line only (the backend default: sales calls
    // carry no outcome verdict and would inflate the pending tile).
    line?: CallLine
  },
  opts: Pick<Options, "signal"> = {},
) {
  return api<CallStats>(withQuery("/api/v1/calls/stats", params), opts)
}

export function fetchCallDetail(callId: string, opts: Pick<Options, "signal"> = {}) {
  return api<CallDetail>(`/api/v1/calls/${callId}`, opts)
}

// Platform-admin only: hard-deletes the call and everything hanging off it
// (analytics, FAQ occurrences, identifiers, surveys, stored recording).
export function deleteCall(callId: string) {
  return api<void>(`/api/v1/calls/${callId}`, {
    method: "DELETE",
    parseJson: false,
  })
}

// The generic api() helper always parses JSON, so recording audio needs its own
// path: same auth headers, but it returns the raw audio body (audio/mpeg) as a
// Blob for <audio> playback (the browser can't send the Clerk bearer on an
// <audio src>). Error bodies are still parsed, so a 404's `detail` (e.g.
// "Recording not available") reaches the player.
export function fetchCallRecording(
  callId: string,
  opts: Pick<Options, "signal"> = {},
): Promise<Blob> {
  return fetchRecordingAudio(`/api/v1/calls/${callId}/recording`, opts)
}

// The emailed recording link. No Clerk session: the signed token is the whole
// authorization, and api-side it plays this one recording and nothing else.
export function fetchPublicSalesRecording(token: string): Promise<Blob> {
  return fetchRecordingAudio(`/api/v1/public/sales-recordings/${encodeURIComponent(token)}`)
}

function fetchRecordingAudio(
  path: string,
  opts: Pick<Options, "signal"> = {},
): Promise<Blob> {
  return request(
    path,
    { method: "GET", json: false, signal: opts.signal, timeoutMs: DOWNLOAD_TIMEOUT_MS },
    (res) => res.blob(),
  )
}

export function fetchCallMetricsSummary(
  params: CallMetricsBaseParams & DateWindowParams,
  opts: Pick<Options, "signal"> = {},
) {
  return api<CallMetricsSummary>(
    withQuery("/api/v1/reporting/call-metrics/summary", params),
    opts,
  )
}

export function fetchRevenueSummary(
  params: { hotel_id: string; basis?: RevenueBasis } & DateWindowParams,
  opts: Pick<Options, "signal"> = {},
) {
  return api<RevenueSummary>(
    withQuery("/api/v1/reporting/revenue/summary", params),
    opts,
  )
}

export function fetchCallMetricsHourly(
  params: CallMetricsBaseParams,
  opts: Pick<Options, "signal"> = {},
) {
  return api<CallMetricsHourlyResponse>(
    withQuery("/api/v1/reporting/call-metrics/volume/hourly", params),
    opts,
  )
}

export function fetchCallMetricsDaily(
  params: CallMetricsBaseParams & { start_date: string; end_date: string },
  opts: Pick<Options, "signal"> = {},
) {
  return api<CallMetricsDailyRow[]>(
    withQuery("/api/v1/reporting/call-metrics/volume/daily", params),
    opts,
  )
}

export function fetchCallMetricsMonthly(
  params: CallMetricsBaseParams & { start_month: string; end_month: string },
  opts: Pick<Options, "signal"> = {},
) {
  return api<CallMetricsMonthlyRow[]>(
    withQuery("/api/v1/reporting/call-metrics/volume/monthly", params),
    opts,
  )
}

// Calls answered by the informational agent, whatever the hotel runs today.
export type InformationalSummary = {
  total_calls: number
  total_call_seconds: number
  outcomes: Record<InformationalOutcome, number> // add up to total_calls
  // Questions, not calls; before_transfer is the part from calls then sent to staff.
  questions_answered: { questions: number; calls: number; before_transfer: number }
  reasons: ReasonCount[] // a call with two reasons counts under both
  booking_interest: { reasons: string[]; calls: number; transferred_calls: number }
  // Most calls first; they add up to outcomes.sent_to_staff. Current departments
  // are listed even with no calls; null = the number matched no department.
  departments: { department: string | null; calls: number }[]
  // All time, whatever the dates: a question stays open until it is answered.
  needs_input: {
    items: {
      id: string
      question: string
      suggested_section: string | null // KB editor section id
      suggested_section_title: string | null
      calls: number
      transferred_calls: number // calls sent to staff because of this question
      last_asked_at: string
    }[]
    open_count: number
    confirm_count: number
  }
}

export function fetchInformationalSummary(
  params: { hotel_id: string; start_date?: string; end_date?: string },
  opts: Pick<Options, "signal"> = {},
) {
  return api<InformationalSummary>(
    withQuery("/api/v1/reporting/informational/summary", params),
    opts,
  )
}

// Static vocabulary — not hotel-scoped, so the call log can ask for it in the
// portfolio view too.
export function fetchCallReasons(opts: Pick<Options, "signal"> = {}) {
  return api<CallReasonsResponse>("/api/v1/reporting/call-reasons", opts)
}

export function fetchNotBookedTaxonomy(opts: Pick<Options, "signal"> = {}) {
  return api<NotBookedTaxonomyResponse>("/api/v1/reporting/not-booked/taxonomy", opts)
}

export function fetchNotBookedBreakdown(
  params: CallMetricsBaseParams & DateWindowParams,
  opts: Pick<Options, "signal"> = {},
) {
  return api<NotBookedBreakdownResponse>(
    withQuery("/api/v1/reporting/not-booked/breakdown", params),
    opts,
  )
}

export function fetchNotBookedSeasonality(
  params: CallMetricsBaseParams & { start_month: string; end_month: string },
  opts: Pick<Options, "signal"> = {},
) {
  return api<NotBookedSeasonalityRow[]>(
    withQuery("/api/v1/reporting/not-booked/seasonality", params),
    opts,
  )
}

export function fetchFaqs(
  params: CallMetricsBaseParams & DateWindowParams,
  opts: Pick<Options, "signal"> = {},
) {
  return api<FaqResponse>(withQuery("/api/v1/reporting/faqs", params), opts)
}

export function fetchFaqOccurrences(
  params: CallMetricsBaseParams & DateWindowParams & {
    group_id: string
    variant?: string
    limit?: number
    offset?: number
  },
  opts: Pick<Options, "signal"> = {},
) {
  return api<FaqOccurrencesResponse>(
    withQuery("/api/v1/reporting/faqs/occurrences", params),
    opts,
  )
}

// ── Knowledge base suggestions (KB Suggestions page) ────────────────────────
//
// Questions the voice agent could not answer for lack of information, turned
// into suggested knowledge base additions after each reservations-line call
// (backend api/kb_suggestions.py). Hotel-scoped: every call sends hotel_id.

// "confirmed_absent": the hotel confirmed it does not offer the thing asked
// about. The agent is told, and the question is never raised again.
export type KbSuggestionStatus = "open" | "resolved" | "dismissed" | "confirmed_absent"
// "gap": the agent could not answer. "confirm": the agent told the caller the
// hotel does not have it while the knowledge base says nothing either way, so
// the hotel is asked to confirm.
export type KbSuggestionKind = "gap" | "confirm" | "verify" | "incorrect"

// `open` counts gaps, verification and incorrect answers (the sidebar badge); open "please confirm"
// items are counted apart in `confirm`.
export type KbSuggestionCounts = Record<KbSuggestionStatus, number> & { confirm: number }

export type KbSuggestion = {
  id: string
  question: string
  missing_info: string
  guidance: string // what kind of information to add (never the answer)
  suggested_section: string | null // KB editor section id
  suggested_section_title: string | null
  status: KbSuggestionStatus
  agent_answer: string | null
  kb_evidence: string | null
  kind: KbSuggestionKind
  occurrence_count: number // calls on which a guest asked this
  // Calls transferred to staff BECAUSE of this question.
  transferred_count: number
  first_asked_at: string
  last_asked_at: string
  resolved_at: string | null // when it was last marked done / dismissed
  resolved_by_email: string | null
  created_at: string
}

// Every suggestion of one status, ordered by transferred calls, then calls,
// then recency. `counts` covers all three statuses.
export type KbSuggestionListResponse = {
  activity: { calls: number; checked: number; pending: number; failed: number }
  verify: number
  incorrect: number
  items: KbSuggestion[]
  counts: KbSuggestionCounts
}

export type KbSuggestionOccurrence = {
  id: string
  question_text: string | null // the guest's question; null when redacted for privacy
  asked_at: string
  led_to_transfer: boolean
  call_transferred: boolean
  transfer_department_name: string | null
  call_record_id: string
  provider_call_id: string | null // the id the Call Log search filters on
}

export type KbSuggestionOccurrencesResponse = {
  total: number
  occurrences: KbSuggestionOccurrence[] // newest first
}

export function fetchKbSuggestions(
  params: { hotel_id: string; status: KbSuggestionStatus },
  opts: Pick<Options, "signal"> = {},
) {
  return api<KbSuggestionListResponse>(withQuery("/api/v1/kb-suggestions", params), opts)
}

export function fetchKbSuggestionCounts(
  params: { hotel_id: string },
  opts: Pick<Options, "signal"> = {},
) {
  return api<KbSuggestionCounts>(withQuery("/api/v1/kb-suggestions/counts", params), opts)
}

export function fetchKbSuggestionOccurrences(
  params: { hotel_id: string; suggestion_id: string; limit?: number; offset?: number },
  opts: Pick<Options, "signal"> = {},
) {
  const { suggestion_id, ...query } = params
  return api<KbSuggestionOccurrencesResponse>(
    withQuery(`/api/v1/kb-suggestions/${encodeURIComponent(suggestion_id)}/occurrences`, query),
    opts,
  )
}

// Resolve ("Mark as done"), dismiss or reopen. Returns the refreshed counts.
export function updateKbSuggestionStatus(
  hotelId: string,
  suggestionId: string,
  status: KbSuggestionStatus,
) {
  return api<KbSuggestionCounts>(
    withQuery(`/api/v1/kb-suggestions/${encodeURIComponent(suggestionId)}`, { hotel_id: hotelId }),
    { method: "PATCH", body: { status } },
  )
}

// ── Demo hotel builder (Demo Hotels page) ───────────────────────────────────
//
// Lets a platform admin spin up (or refresh) a mock-PMS demo hotel from a
// single JSON spec, either hand-filled from a downloadable template or
// drafted by a one-shot LLM web-search auto-fill. See DemoHotelSpec below —
// the backend validates with `extra: "forbid"`, so the UI must never send
// fields outside this shape.

export type DemoHotelBasics = {
  hotel_id: string
  display_name: string
  timezone: string
  currency: string
  agent_name?: string | null
  first_message?: string | null
  email_from?: string | null
}

export type DemoDepartmentInput = {
  name: string
  phone_number: string
  routing_rules: string
  is_default: boolean
}

export type DemoKnowledgeField = {
  // A canonical KB field key (e.g. "cin", "petFee") when the value fits a
  // built-in field, or any other key for overflow data. `label` is only set
  // for overflow fields; canonical keys derive their label from the KB
  // section template (see defaultSections() in the knowledge-base editor).
  key: string
  label?: string | null
  value: string
}

export type DemoKnowledgeSection = {
  // One of the fixed KB section ids (e.g. "overview", "checkin"). The display
  // title comes from the section template, not the spec.
  section_id: string
  fields: DemoKnowledgeField[]
}

export type DemoRoomInput = {
  room_type_id: string
  room_name: string
  description?: string | null
  max_occupancy?: number
  nightly_rate: string
  rate_id?: string
  rate_name?: string
  available_count?: number
  image_url?: string | null
  metadata?: Record<string, string>
}

export type DemoHotelSpec = {
  spec_version: 1
  hotel: DemoHotelBasics
  departments: DemoDepartmentInput[]
  knowledge: DemoKnowledgeSection[]
  rooms: DemoRoomInput[]
}

export type DemoHotelResult = {
  hotel_id: string
  // "validated" only appears when dry_run=true and the spec targets a
  // hotel_id that doesn't already exist; a dry run against an *existing*
  // demo hotel's id still reports "updated" so the review screen can warn
  // before the real (non-dry-run) call overwrites it.
  action: "created" | "updated" | "validated"
  rooms_written: number
  knowledge_entries_written: number
  departments_written: number
  room_mapping_refreshed: boolean
}

export type DemoSpecTemplate = {
  spec_version: 1
  json_schema: object
  example: DemoHotelSpec
  llm_prompt: string
}

export type DemoSpecDraft = {
  spec: DemoHotelSpec
  warnings: string[]
}

export function fetchDemoSpecTemplate(opts: Pick<Options, "signal"> = {}) {
  return api<DemoSpecTemplate>("/api/v1/admin/demo-hotels/template", opts)
}

export function createDemoHotel(
  spec: DemoHotelSpec,
  opts: { dryRun?: boolean; signal?: AbortSignal } = {},
) {
  return api<DemoHotelResult>(
    withQuery("/api/v1/admin/demo-hotels", { dry_run: opts.dryRun ?? false }),
    { method: "POST", body: spec, signal: opts.signal },
  )
}

// Single-pass LLM web-search draft. Slow (roughly 10-90s) — callers should
// show progress and support cancellation via `signal`.
export function autoFillDemoSpec(query: string, signal?: AbortSignal) {
  return api<DemoSpecDraft>("/api/v1/admin/demo-hotels/auto-fill", {
    method: "POST",
    body: { query },
    signal,
    timeoutMs: LONG_TIMEOUT_MS,
  })
}

// Client-side filter — demo hotels are just hotels on the mock PMS adapter;
// there's no separate backend flag for it.
export function filterMockHotels(
  hotels: AdminHotelListItem[],
): AdminHotelListItem[] {
  return hotels.filter((h) => h.pms_provider === "mock")
}

// Shared with the Room Mapping tab's "Refresh from PMS" action
// (components/knowledge-base/room-mapping-tab.tsx calls the same route
// inline) — exported here too so the Demo Hotels wizard's "retry room
// mapping refresh" button doesn't have to duplicate the raw api() call.
export function refreshHotelRoomTypes(hotelId: string) {
  return api<unknown>(`/api/v1/admin/hotels/${hotelId}/room-types/refresh`, {
    method: "POST",
  })
}

// Automatically captured sales inquiries and shared follow-up tracking.
export type SalesFollowUpStatus = "not_started" | "call_attempted" | "contacted" | "booked" | "closed"
export type SalesInquiryItem = SalesInquiry & {
  // The list may span an organization; detail/patch and the roster used to
  // edit an assignment are keyed by the row's own hotel.
  hotel_id: string
  provider_call_id: string | null
  follow_up_status: SalesFollowUpStatus
  // A name from the hotel's sales-rep roster, not a user account — the
  // notification email goes to a shared mailbox whose readers have no login.
  assigned_rep: string | null
  version: number
  // True once a privacy erasure has pseudonymized the row. It stays listed for
  // its event lineage but is read-only: the PATCH refuses (409).
  erased: boolean
  // Present only when this inquiry has a delivery; a hotel with no lead
  // delivery has none, so its rows show no empty column.
  lead_delivery?: LeadDeliveryState | null
  // Follow-up reminder emails sent for this inquiry, and when the last went.
  reminder_count?: number
  last_reminder_at?: string | null
  reminder_status?: string | null
}
// One save is one entry: the outcome line in `text`, the typed note beneath.
export type SalesActivity = {
  id: string
  at: string
  actor: string
  source: "dashboard" | "email_link"
  kind: "status" | "assignment" | "note"
  text: string
  note: string | null
}
export type SalesInquiryDetail = SalesInquiryItem & {
  activity: SalesActivity[]
  // The no-login link the notification email carried, re-derived so it can be
  // handed out again. Null once the inquiry has been erased.
  follow_up_url: string | null
  // The persisted call it came from, for playing the recording through
  // fetchCallRecording. Null until the call is finalized.
  call_record_id?: string | null
  call_created_at?: string | null
  has_recording?: boolean
  // The emailed recording link. Null when the email carried none or the hotel
  // has switched the feature off.
  recording_link_status?: SalesRecordingLinkStatus | null
  recording_link_expires_at?: string | null
}
export type SalesRecordingLinkStatus = "active" | "expired"
export type SalesInquiryPage = { items: SalesInquiryItem[]; total: number; counts: Partial<Record<SalesFollowUpStatus, number>> }
export type SalesInquiryPatch = {
  version: number
  follow_up_status?: SalesFollowUpStatus
  left_voicemail?: boolean
  assigned_rep?: string | null
  note?: string
}
export function fetchSalesInquiries(hotelIds: string | string[], filters: Record<string, QueryValue>) {
  return api<SalesInquiryPage>(withQuery("/api/v1/sales-inquiries", { hotel_id: hotelIds, ...filters }))
}
export function fetchSalesAssignees(hotelId: string) {
  return api<string[]>(withQuery("/api/v1/sales-inquiries/assignees", { hotel_id: hotelId }))
}
// The department filter's choices across the scoped hotels; `current: false`
// marks a department since deleted (its inquiries stay findable).
export type SalesDepartmentOption = { id: string; name: string; hotel_id: string; current: boolean }
export function fetchSalesDepartmentOptions(hotelIds: string | string[]) {
  return api<SalesDepartmentOption[]>(withQuery("/api/v1/sales-inquiries/departments", { hotel_id: hotelIds }))
}
export function fetchSalesInquiry(hotelId: string, id: string) {
  return api<SalesInquiryDetail>(withQuery(`/api/v1/sales-inquiries/${encodeURIComponent(id)}`, { hotel_id: hotelId }))
}
export function updateSalesInquiry(hotelId: string, id: string, body: SalesInquiryPatch) {
  return api<SalesInquiryDetail>(withQuery(`/api/v1/sales-inquiries/${encodeURIComponent(id)}`, { hotel_id: hotelId }), { method: "PATCH", body })
}
// Platform-admin only; anyone else gets a 404.
export function deleteSalesInquiry(hotelId: string, id: string) {
  return api<void>(withQuery(`/api/v1/sales-inquiries/${encodeURIComponent(id)}`, { hotel_id: hotelId }), { method: "DELETE", parseJson: false })
}

// ── The emailed follow-up page ──────────────────────────────────────────────
// Reached from the sales notification email with no Clerk session; the signed
// token in the URL is the whole authorization, so these two calls carry no
// hotel_id and `api()` sends no Authorization header (none is set on a public
// route). Everything the page renders comes back in one response.
export type SalesFollowUpOutcome = "call_attempted" | "contacted" | "booked" | "closed"
export type PublicSalesInquiry = {
  hotel_display_name: string
  // Matches the page to its email. Emails sent before it existed show only
  // the received time.
  reference: string
  received_at_human: string
  follow_up_status: SalesFollowUpStatus
  follow_up_status_label: string
  assigned_rep: string | null
  version: number
  sales_reps: string[]
  outcomes: Array<{ value: SalesFollowUpOutcome; label: string }>
}
export type PublicSalesUpdate = {
  version: number
  rep_name: string
  outcome: SalesFollowUpOutcome
  left_voicemail?: boolean
  note?: string
}
function publicInquiryPath(token: string) {
  return `/api/v1/public/sales-inquiries/${encodeURIComponent(token)}`
}
export function fetchPublicSalesInquiry(token: string) {
  return api<PublicSalesInquiry>(publicInquiryPath(token))
}
export function logPublicSalesUpdate(token: string, body: PublicSalesUpdate) {
  return api<PublicSalesInquiry>(publicInquiryPath(token), { method: "POST", body })
}

// Party size the way the caller said it: "150–200", "40", or "at least a
// hundred (100)" when their words carry a hedge the numbers can't. Null when
// nothing was given. Mirrors the email's rendering so staff read the same
// thing in both places.
export function formatHeadcount(row: {
  headcount_text: string | null
  headcount_min: number | null
  headcount_max: number | null
}): string | null {
  return formatRange(row.headcount_text, row.headcount_min, row.headcount_max)
}

// Guest rooms, rendered exactly like the party size.
export function formatGuestRooms(row: {
  guest_rooms_text?: string | null
  guest_rooms_min?: number | null
  guest_rooms_max?: number | null
}): string | null {
  return formatRange(row.guest_rooms_text ?? null, row.guest_rooms_min ?? null, row.guest_rooms_max ?? null)
}

// The guest-room line both inquiry pages show: the count when there is one
// ("30–40 rooms", or the caller's own words), else the yes/no answer.
export function guestRoomsLabel(row: {
  guest_rooms_text?: string | null
  guest_rooms_min?: number | null
  guest_rooms_max?: number | null
  needs_guest_rooms: boolean | null
}): string | null {
  const rooms = formatGuestRooms(row)
  if (rooms) return /^[\d,\u2013]+$/.test(rooms) ? `${rooms} rooms` : rooms
  if (row.needs_guest_rooms === null) return null
  return row.needs_guest_rooms ? "Rooms needed, number not given" : "No guest rooms needed"
}

function formatRange(text: string | null, low: number | null, high: number | null): string | null {
  if (low === null || high === null) return text
  const figure = low === high ? low.toLocaleString() : `${low.toLocaleString()}\u2013${high.toLocaleString()}`
  if (!text || text.toLowerCase() === figure.toLowerCase()) return figure
  return `${text} (${figure})`
}

"use client"

import { Suspense, useEffect, useLayoutEffect, useRef, useState, Fragment } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import useSWR from "swr"
import { CallRecordingPlayer } from "@/components/call-recording-player"
import { describeApiError } from "@/lib/api-error"
import { linkDeliveryProblem } from "@/lib/provider-delivery"
import { changeStatusLabel, newStayHeading, stayLines } from "@/lib/reservation-changes"
import {
  BadgeCheck,
  CalendarCheck,
  CalendarClock,
  CalendarX,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  CircleHelp,
  ExternalLink,
  Link2,
  Loader2,
  Megaphone,
  MessageCircleQuestion,
  MessagesSquare,
  Phone,
  PhoneForwarded,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { DateRangeFilter } from "@/components/date-range-filter"
import { RefreshButton } from "@/components/refresh-button"
import { Sidebar } from "@/components/sidebar"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useScopedSWR } from "@/hooks/use-scoped-swr"
import {
  type AgentMode,
  type CallDetail,
  type CallLine,
  type CallListItem,
  type CallOutcomeFilter,
  type CallSearchSnippet,
  type CancellationAttempt,
  type CancellationFilter,
  type CancellationOutcome,
  type CancellationStatus,
  type ChangeFilter,
  type ChangeOutcome,
  type ChangeStatus,
  type ReservationChange,
  type SentLink,
  deleteCall,
  fetchCallDepartments,
  fetchCallDetail,
  fetchCallStats,
  fetchCallReasons,
  fetchCalls,
  fetchNotBookedTaxonomy,
} from "@/lib/api"
import { useCurrentUser } from "@/lib/current-user-context"
import {
  ALL_TIME,
  CALL_LOG_DEFAULT_TIMESPAN,
  dateRangeError,
  formatShortDate,
  initialCallLogTimespan,
  rangeForTimespan,
} from "@/lib/date-range"
import { useHotel } from "@/lib/hotel-context"
import {
  INFORMATIONAL_OUTCOMES,
  NO_DRILLDOWN,
  drilldownLabel,
  parseDrilldown,
  sharePercent,
} from "@/lib/informational-calls"

const PAGE_SIZE = 50

// The outcome dropdown filters on three dimensions. The first six entries are
// the server-derived outcome buckets; the next two filter on transfer and the
// last three on cancellation instead, both orthogonal (a transferred or
// cancelled call still lands in booked / not_bookable / …), so picking one
// clears the outcome narrowing and vice versa.
type TransferChoice = "transferred" | "not_transferred"
type CancellationChoice =
  | "cancellation_cancelled"
  | "cancellation_attempted"
  | "cancellation_needs_verification"
type ReservationChangeChoice = "change_changed" | "change_attempted" | "change_needs_verification"
type OutcomeFilter =
  | "all"
  | CallOutcomeFilter
  | "questions_answered"
  | "knowledge_gap"
  | TransferChoice
  | CancellationChoice
  | ReservationChangeChoice

// `for` says which guest-line agent an outcome belongs to: booking outcomes
// never apply to an informational call and the reverse, so the dropdown only
// lists the ones the calls on screen can have.
const outcomeFilterOptions: Array<{
  value: OutcomeFilter
  label: string
  for?: AgentMode
}> = [
  { value: "all", label: "All outcomes" },
  { value: "booked", label: "Booked", for: "bookings" },
  { value: "link_sent", label: "Link Sent", for: "bookings" },
  { value: "not_booked", label: "Not Booked", for: "bookings" },
  { value: "not_bookable", label: "Not Bookable", for: "bookings" },
  { value: "pending", label: "Pending", for: "bookings" },
  ...INFORMATIONAL_OUTCOMES.map(({ value, label }) => ({
    value,
    label,
    for: "informational" as const,
  })),
  { value: "questions_answered", label: "Had a question answered", for: "informational" },
  { value: "knowledge_gap", label: "Knowledge gap", for: "informational" },
  { value: "transferred", label: "Transferred" },
  { value: "not_transferred", label: "Not transferred" },
  { value: "cancellation_cancelled", label: "Cancelled" },
  { value: "cancellation_attempted", label: "Cancellation attempted" },
  { value: "cancellation_needs_verification", label: "Needs verification" },
  { value: "change_changed", label: "Reservation changed" },
  { value: "change_attempted", label: "Change attempted" },
  { value: "change_needs_verification", label: "Check change" },
]

const outcomeFilterValues = new Set<string>(outcomeFilterOptions.map((o) => o.value))

// The dropdown draws a divider above each of these entries. What follows the
// first cuts across the outcomes (a call sent to staff can have had a question
// answered), then come transfer, cancellation and reservation changes.
const firstInformationalTag: OutcomeFilter = "questions_answered"
const firstTransferChoice: OutcomeFilter = "transferred"
const firstCancellationChoice: OutcomeFilter = "cancellation_cancelled"
const firstChangeChoice: OutcomeFilter = "change_changed"

const cancellationChoiceParams: Record<CancellationChoice, CancellationFilter> = {
  cancellation_cancelled: "cancelled",
  cancellation_attempted: "attempted",
  cancellation_needs_verification: "needs_verification",
}

function isCancellationChoice(filter: OutcomeFilter): filter is CancellationChoice {
  return filter in cancellationChoiceParams
}

const changeChoiceParams: Record<ReservationChangeChoice, ChangeFilter> = {
  change_changed: "changed",
  change_attempted: "attempted",
  change_needs_verification: "needs_verification",
}

function isChangeChoice(filter: OutcomeFilter): filter is ReservationChangeChoice {
  return filter in changeChoiceParams
}

// Splits the single dropdown value back into the backend query params.
function outcomeFilterParams(filter: OutcomeFilter): {
  outcome?: CallOutcomeFilter
  questions_answered?: boolean
  knowledge_gap?: boolean
  transferred?: boolean
  cancellation?: CancellationFilter
  change?: ChangeFilter
} {
  if (filter === "all") return {}
  if (filter === "questions_answered") return { questions_answered: true }
  if (filter === "knowledge_gap") return { knowledge_gap: true }
  if (filter === "transferred") return { transferred: true }
  if (filter === "not_transferred") return { transferred: false }
  if (isCancellationChoice(filter)) return { cancellation: cancellationChoiceParams[filter] }
  if (isChangeChoice(filter)) return { change: changeChoiceParams[filter] }
  return { outcome: filter }
}

// Which inbound line the call arrived on (CallRecord.line). Sales-line calls
// carry a sales inquiry instead of a booking outcome.
const lineFilterOptions: Array<{ value: "all" | CallLine; label: string }> = [
  { value: "all", label: "All lines" },
  { value: "reservations", label: "Guest" },
  { value: "sales", label: "Sales" },
]
const lineFilterValues = new Set(lineFilterOptions.map((o) => o.value))

// Which agent answered a guest-line call (CallRecord.agent_mode). Only offered
// when the calls in view include both kinds.
const modeFilterOptions: Array<{ value: "all" | AgentMode; label: string }> = [
  { value: "all", label: "All guest calls" },
  { value: "bookings", label: "Bookings agent" },
  { value: "informational", label: "Informational agent" },
]

// `showMode` names the agent on every guest-line badge; without it only the
// informational ones are marked, so a bookings-only hotel reads plain "Guest".
function LineBadge({
  line,
  agentMode,
  showMode,
}: {
  line: CallLine
  agentMode: AgentMode | null
  showMode: boolean
}) {
  if (line === "sales") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2.5 py-1 text-xs font-medium text-warning">
        <Megaphone className="w-3 h-3" />
        Sales
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
      <Phone className="w-3 h-3" />
      {agentMode === "informational"
        ? "Guest · Informational"
        : showMode
          ? "Guest · Bookings"
          : "Guest"}
    </span>
  )
}

// Mirrors the backend's not-booked taxonomy categories.
const notBookedReasonOptions = ["Price", "Availability", "Amenities", "Policy", "Other"]

// Outcome precedence and evidence are resolved by the backend; this only says
// how each one looks. The informational labels and hints are the dashboard's.
const NEUTRAL_BADGE = "bg-muted text-muted-foreground border border-border"
const GOOD_BADGE = "bg-success/10 text-success border border-success/20"
const ATTENTION_BADGE = "bg-warning/10 text-warning border border-warning/20"

const outcomeBadgeStyles: Record<CallOutcomeFilter, string> = {
  booked: GOOD_BADGE,
  link_sent: ATTENTION_BADGE,
  not_booked: "bg-[#9ca3af]/10 text-[#6b7280] border border-[#9ca3af]/20",
  not_bookable: NEUTRAL_BADGE,
  pending: NEUTRAL_BADGE,
  answered: GOOD_BADGE,
  sent_to_staff: NEUTRAL_BADGE,
  transfer_not_completed: ATTENTION_BADGE,
  not_fully_answered: ATTENTION_BADGE,
  no_request: NEUTRAL_BADGE,
  not_analyzed: NEUTRAL_BADGE,
}

function OutcomeBadge({ outcome }: { outcome: CallOutcomeFilter }) {
  return (
    <span
      className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap ${outcomeBadgeStyles[outcome]}`}
      title={INFORMATIONAL_OUTCOMES.find((o) => o.value === outcome)?.hint}
    >
      {outcomeFilterOptions.find((o) => o.value === outcome)?.label}
    </span>
  )
}

// Additive tag on an informational call: the caller asked something about the
// hotel that the agent could not answer — a prompt to add it to the knowledge base.
function KnowledgeGapBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-dashed border-destructive/40 text-destructive whitespace-nowrap"
      title="The caller asked something about the hotel the agent could not answer"
    >
      <MessageCircleQuestion className="w-3 h-3" aria-hidden="true" />
      Knowledge gap
    </span>
  )
}

// An informational call's knowledge gap, as a small icon on the same line as
// the outcome so every row is one line high. Hovering names it; clicking spells
// it out in place (and does not open the call), clicking again folds it back.
// A transfer needs no tag here: "Sent to staff" and the Department column say it.
function CompactKnowledgeGap() {
  const [open, setOpen] = useState(false)
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        setOpen((value) => !value)
      }}
      title={open ? "Show less" : "Knowledge gap"}
      aria-label={open ? "Show tag as an icon" : "Knowledge gap. Show in full"}
      aria-expanded={open}
      className="inline-flex shrink-0 items-center"
    >
      {open ? (
        <KnowledgeGapBadge />
      ) : (
        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-destructive/40 text-destructive">
          <MessageCircleQuestion className="h-3 w-3" aria-hidden="true" />
        </span>
      )}
    </button>
  )
}

// Everything an informational call was about, in the order it came up. The
// reasons are equals: the backend stores them as a first plus the rest, but
// nothing ranks them, so they are always shown as one list.
function callReasonsOf(call: CallListItem): string[] {
  const first = call.analytics?.call_reason
  if (!first) return []
  return [first, ...(call.analytics?.call_reason_secondary ?? [])]
}

function CallReasonChips({ reasons }: { reasons: string[] }) {
  return (
    <>
      {reasons.map((name) => (
        <span
          key={name}
          className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground whitespace-nowrap"
        >
          {name}
        </span>
      ))}
    </>
  )
}

// The table's reasons cell. A call can have several reasons, and letting them
// wrap made some rows three or four lines tall, so the cell stays one line:
// as many chips as fit its fixed width, then a "+N" control for the rest.
// "+N" opens only this cell (the chips wrap); the row's own click still opens
// the whole call, so the two never fight.
const REASONS_CELL_WIDTH = "w-64"
// Room kept free for the "+N" control when not every chip fits.
const MORE_CONTROL_WIDTH = 44

function CallReasonsCell({ reasons }: { reasons: string[] }) {
  const [open, setOpen] = useState(false)
  // null = not measured yet: every chip is rendered once, off-screen in effect
  // (clipped by overflow-hidden), so their widths can be read before paint.
  const [fits, setFits] = useState<number | null>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const key = reasons.join("|")

  useLayoutEffect(() => {
    setFits(null)
    setOpen(false)
  }, [key])

  useLayoutEffect(() => {
    if (fits !== null || open) return
    const row = rowRef.current
    if (!row) return
    const chips = Array.from(row.querySelectorAll<HTMLElement>("[data-chip]"))
    const left = row.getBoundingClientRect().left
    const rightEdge = (el: HTMLElement) => el.getBoundingClientRect().right - left
    const width = row.clientWidth
    let count = chips.length
    if (chips.length > 0 && rightEdge(chips[chips.length - 1]) > width) {
      count = chips.filter((chip) => rightEdge(chip) <= width - MORE_CONTROL_WIDTH).length
      // Always show one, even if it alone is wider than the cell (it truncates).
      count = Math.max(count, 1)
    }
    setFits(count)
  }, [fits, open, key])

  const chipClass = "rounded bg-muted px-2 py-1 text-xs text-muted-foreground whitespace-nowrap"
  if (open) {
    return (
      <div className={`flex flex-wrap items-center gap-1.5 ${REASONS_CELL_WIDTH}`}>
        {reasons.map((name) => (
          <span key={name} className={chipClass}>
            {name}
          </span>
        ))}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            setOpen(false)
          }}
          className="rounded px-1.5 py-1 text-xs font-medium text-primary hover:underline"
        >
          Show less
        </button>
      </div>
    )
  }
  const shown = fits === null ? reasons : reasons.slice(0, fits)
  const hidden = reasons.length - shown.length
  return (
    <div
      ref={rowRef}
      className={`flex flex-nowrap items-center gap-1.5 overflow-hidden ${REASONS_CELL_WIDTH}`}
    >
      {shown.map((name) => (
        <span
          key={name}
          data-chip
          // Full width while measuring and when several fit; a lone chip wider
          // than the cell is the only one allowed to shrink and truncate.
          className={`${chipClass} ${fits !== null && shown.length === 1 ? "min-w-0 truncate" : "shrink-0"}`}
          title={name}
        >
          {name}
        </span>
      ))}
      {hidden > 0 && (
        <button
          type="button"
          onClick={(event) => {
            // The row's click opens the whole call; this opens only the reasons.
            event.stopPropagation()
            setOpen(true)
          }}
          title={reasons.slice(shown.length).join(", ")}
          aria-label={`Show ${hidden} more call ${hidden === 1 ? "reason" : "reasons"}`}
          className="shrink-0 rounded border border-border bg-card px-1.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
        >
          +{hidden}
        </button>
      )}
    </div>
  )
}

// What an informational call was about, above its transcript.
function CallReasonPanel({ call }: { call: CallListItem }) {
  const reasons = callReasonsOf(call)
  if (call.agent_mode !== "informational" || reasons.length === 0) return null
  return (
    <div className="mb-6">
      <h4 className="text-sm font-semibold text-foreground mb-3">
        {reasons.length === 1 ? "Call reason" : "Call reasons"}
      </h4>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <CallReasonChips reasons={reasons} />
        {call.analytics?.knowledge_gap && <KnowledgeGapBadge />}
      </div>
    </div>
  )
}

// The questions behind the dashboard's "questions answered" number, so it can
// be checked against the transcript below.
function CallQuestionsPanel({ analytics }: { analytics: CallDetail["analytics"] | undefined }) {
  const questions = (analytics?.questions_asked ?? []).flatMap((q) =>
    typeof q === "object" && q.answered !== undefined ? [q] : [],
  )
  if (questions.length === 0) return null
  const answered = questions.filter((q) => q.answered).length
  return (
    <div className="mb-6">
      <h4 className="text-sm font-semibold text-foreground mb-3">
        Questions answered: {answered} of {questions.length}
      </h4>
      <ul className="space-y-1.5 text-sm text-muted-foreground">
        {questions.map((q, index) => (
          <li key={index} className="flex items-start gap-2">
            {q.answered ? (
              <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Answered" />
            ) : (
              <X className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Not answered" />
            )}
            {q.question}
          </li>
        ))}
      </ul>
    </div>
  )
}

// Additive tag next to the outcome badge: the call ended forwarded to a human.
// Outlined (not filled) so it reads as a second dimension rather than a sixth
// outcome. Names the department when the backend could resolve one.
function TransferBadge({ department }: { department: string | null }) {
  return (
    <span
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-dashed border-warning/50 text-warning whitespace-nowrap"
      title={department ? `Transferred to ${department}` : "Transferred to a human"}
    >
      <PhoneForwarded className="w-3 h-3" aria-hidden="true" />
      {department ? `Transferred → ${department}` : "Transferred"}
    </span>
  )
}

// Additive tag, like TransferBadge: the call's cancellation activity. A red
// "Verify" tag rides separately — one call can cancel one reservation and
// leave another's outcome unknown, so it is never folded into the group.
function CancellationBadges({
  outcome,
  status,
  needsVerification,
}: {
  outcome: CancellationOutcome | null
  status: CancellationStatus | null
  needsVerification: boolean
}) {
  return (
    <>
      {outcome === "cancelled" && (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-dashed border-primary/50 text-primary whitespace-nowrap"
          title="A reservation was cancelled on this call"
        >
          <CalendarX className="w-3 h-3" aria-hidden="true" />
          Cancelled
        </span>
      )}
      {outcome === "attempted" && (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-dashed border-border text-muted-foreground whitespace-nowrap"
          title={status ? `Cancellation attempted: ${cancellationStatusLabel(status, null)}` : "Cancellation attempted"}
        >
          <CalendarX className="w-3 h-3" aria-hidden="true" />
          Cancellation attempted
        </span>
      )}
      {needsVerification && (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-destructive/10 text-destructive whitespace-nowrap"
          title="A cancel request may or may not have gone through — check the reservation in the PMS"
        >
          <TriangleAlert className="w-3 h-3" aria-hidden="true" />
          Verify in PMS
        </span>
      )}
    </>
  )
}

function cancellationStatusLabel(status: CancellationStatus, reason: string | null): string {
  switch (status) {
    case "cancelled":
      return "Cancelled"
    case "already_cancelled":
      return "Already cancelled before this call"
    case "not_found":
      return "Reservation not found"
    case "needs_staff":
      if (reason === "third_party_booking") {
        return "Booked through a travel site — told to cancel there"
      }
      return reason === "active_cancellation_penalty"
        ? "Cancellation fee applies — referred to the front desk"
        : "Needs front desk review — not cancelled"
    case "eligible_not_completed":
      return "Eligible, but not cancelled (the caller declined or hung up)"
    case "failed":
      return "System error — nothing was cancelled"
    case "outcome_unknown":
      return "Outcome unknown — check the reservation in the PMS"
    case "started":
      return "No reservation was looked up"
  }
}

function formatStay(attempt: CancellationAttempt): string | null {
  if (attempt.check_in && attempt.check_out) {
    return `${formatShortDate(attempt.check_in)} – ${formatShortDate(attempt.check_out)}`
  }
  return attempt.check_in ? `Arriving ${formatShortDate(attempt.check_in)}` : null
}

type CancellationState = {
  outcome: CancellationOutcome | null
  status: CancellationStatus | null
  needsVerification: boolean
  extractionFailed: boolean
  attempts: CancellationAttempt[]
}

// What the call's cancellation flow did, one line per reservation, shown
// above the transcript. Renders nothing for calls without cancellation
// activity unless their history couldn't be read.
function CancellationPanel({ cancellation }: { cancellation: CancellationState }) {
  const { outcome, status, needsVerification, extractionFailed, attempts } = cancellation
  if (!outcome && !extractionFailed) return null
  return (
    <div className="mb-6 max-w-2xl">
      <h4 className="mb-3 text-sm font-semibold text-foreground">Cancellation</h4>
      {needsVerification && (
        <p className="mb-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          A cancel request on this call may or may not have gone through. Check the reservation in
          the PMS and contact the guest if needed.
        </p>
      )}
      {extractionFailed && !outcome && (
        <p className="text-sm text-muted-foreground">
          This call&apos;s cancellation details couldn&apos;t be read, so it isn&apos;t known whether a
          cancellation was attempted.
        </p>
      )}
      {outcome && attempts.length === 0 && (
        <p className="text-sm text-card-foreground">
          {status === "started"
            ? "The caller asked to cancel, but the call ended or was transferred before a reservation was looked up."
            : status
              ? cancellationStatusLabel(status, null)
              : "Cancellation attempted"}
        </p>
      )}
      {attempts.length > 0 && (
        <ul className="space-y-3">
          {attempts.map((attempt, idx) => {
            const stay = formatStay(attempt)
            return (
              <li key={idx} className="text-sm">
                <p className="text-card-foreground">
                  <span className="font-medium">
                    {attempt.confirmation_number
                      ? `Confirmation ${attempt.confirmation_number}`
                      : "Reservation"}
                  </span>
                  {stay && <span className="text-muted-foreground"> · {stay}</span>}
                </p>
                <p
                  className={
                    attempt.status === "outcome_unknown"
                      ? "text-destructive"
                      : attempt.status === "cancelled"
                        ? "text-primary"
                        : "text-muted-foreground"
                  }
                >
                  {cancellationStatusLabel(attempt.status, attempt.reason)}
                  {attempt.cancellation_number && ` · cancellation number ${attempt.cancellation_number}`}
                  {attempt.lookups > 1 && ` · looked up ${attempt.lookups} times`}
                </p>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// The same tags for a change to a reservation's dates or party. "Check change"
// rides along with either of the others.
function ReservationChangeBadges({
  outcome,
  status,
  needsVerification,
}: {
  outcome: ChangeOutcome | null
  status: ChangeStatus | null
  needsVerification: boolean
}) {
  return (
    <>
      {outcome === "changed" && (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-dashed border-primary/50 text-primary whitespace-nowrap"
          title="A reservation was changed on this call"
        >
          <CalendarClock className="w-3 h-3" aria-hidden="true" />
          Reservation changed
        </span>
      )}
      {outcome === "attempted" && (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-dashed border-border text-muted-foreground whitespace-nowrap"
          title={status ? `Change attempted: ${changeStatusLabel(status)}` : "Change attempted"}
        >
          <CalendarClock className="w-3 h-3" aria-hidden="true" />
          Change attempted
        </span>
      )}
      {needsVerification && (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-destructive/10 text-destructive whitespace-nowrap"
          title="The result of a change could not be confirmed — check the reservation in the PMS"
        >
          <TriangleAlert className="w-3 h-3" aria-hidden="true" />
          Check change
        </span>
      )}
    </>
  )
}

type ReservationChangeState = {
  outcome: ChangeOutcome | null
  status: ChangeStatus | null
  needsVerification: boolean
  extractionFailed: boolean
  changes: ReservationChange[]
}

// Each change asked for on the call, the stay before and after side by side.
// Renders nothing for calls without change activity unless their history
// couldn't be read.
function ReservationChangePanel({ change }: { change: ReservationChangeState }) {
  const { outcome, status, needsVerification, extractionFailed, changes } = change
  if (!outcome && !needsVerification && !extractionFailed) return null
  return (
    <div className="mb-6 max-w-2xl">
      <h4 className="mb-3 text-sm font-semibold text-foreground">Reservation change</h4>
      {needsVerification && (
        <p className="mb-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          The result of a change on this call could not be confirmed. Check the reservation in the
          PMS and contact the guest if needed.
        </p>
      )}
      {extractionFailed && !outcome && (
        <p className="text-sm text-muted-foreground">
          This call&apos;s reservation-change details couldn&apos;t be read, so it isn&apos;t known
          whether a change was attempted.
        </p>
      )}
      {outcome && changes.length === 0 && (
        <p className="text-sm text-card-foreground">
          {status ? changeStatusLabel(status, needsVerification) : "Change attempted"}
        </p>
      )}
      {changes.length > 0 && (
        <ul className="space-y-4">
          {changes.map((entry, idx) => (
            <li key={idx} className="text-sm">
              <p className="font-medium text-card-foreground">
                {entry.confirmation_number
                  ? `Confirmation ${entry.confirmation_number}`
                  : entry.pms_reservation_id
                    ? `Reservation ${entry.pms_reservation_id}`
                    : "Reservation"}
              </p>
              <p
                className={
                  entry.needs_verification || entry.status === "outcome_unknown"
                    ? "text-destructive"
                    : entry.status === "changed"
                      ? "text-primary"
                      : "text-muted-foreground"
                }
              >
                {changeStatusLabel(entry.status, entry.needs_verification)}
              </p>
              {(entry.old || entry.new) && (
                <dl className="mt-2 grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      ["Before", entry.old],
                      [newStayHeading(entry), entry.new],
                    ] as const
                  ).map(
                    ([heading, stay]) =>
                      stay && (
                        <div key={heading} className="rounded-md border border-border bg-card px-3 py-2">
                          <dt className="text-xs text-muted-foreground">{heading}</dt>
                          {stayLines(stay, entry.currency).map((line) => (
                            <dd key={line} className="text-card-foreground">
                              {line}
                            </dd>
                          ))}
                        </div>
                      ),
                  )}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// Characters of a call id shown in the table; the full id is copied.
const CALL_ID_PREVIEW = 8

// Call ID cell — clicking copies the full provider call id to the clipboard.
// stopPropagation keeps the click from toggling the row's transcript panel.
function CopyableCallId({ callId }: { callId: string }) {
  const [copied, setCopied] = useState(false)

  async function handleCopy(e: React.MouseEvent) {
    e.stopPropagation()
    try {
      await navigator.clipboard.writeText(callId)
      setCopied(true)
      toast.success("Call ID copied")
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("Couldn't copy Call ID")
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={`Copy ${callId}`}
      aria-label={`Copy call ID ${callId}`}
      className="group flex items-center gap-1.5 whitespace-nowrap font-mono text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      <span>
        {callId.length > CALL_ID_PREVIEW ? `${callId.slice(0, CALL_ID_PREVIEW)}…` : callId}
      </span>
      {copied ? (
        <Check className="w-3.5 h-3.5 shrink-0 text-primary" />
      ) : (
        <Copy className="w-3.5 h-3.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
      )}
    </button>
  )
}

// Backend datetimes are naive UTC (no zone suffix) — pin them to UTC so the
// browser renders them in the viewer's local time instead of misreading them.
function parseUtc(value: string): Date {
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`)
}

// "Dec 9, 4:30 PM" in the hotel's time; the year only when it isn't this one.
function formatCallStart(startedAt: Date, timeZone: string | undefined): string {
  const year = (date: Date) => date.toLocaleDateString("en-US", { year: "numeric", timeZone })
  return startedAt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: year(startedAt) === year(new Date()) ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  })
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return "—"
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

// Whole-percent share; "—" when there's nothing to divide by.
function formatRate(count: number, denominator: number): string {
  if (denominator <= 0) return "—"
  return `${Math.round((count / denominator) * 100)}%`
}

function StatTile({
  icon: Icon,
  value,
  label,
  detail,
}: {
  icon: typeof Phone
  value: string
  label: string
  // Small line under the label, e.g. the raw count behind a percentage.
  detail?: string
}) {
  return (
    <Card className="metric-card border-border/80 flex-1 min-w-40 py-4">
      <CardContent className="px-4">
        <div className="mb-3 flex items-start justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
        </div>
        <p className="metric-value text-3xl font-semibold leading-tight text-card-foreground">{value}</p>
        {detail && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{detail}</p>}
      </CardContent>
    </Card>
  )
}

// Caller ID is stored E.164. Pretty-print US/Canada (+1) numbers as
// (AAA) BBB-CCCC; leave any other country's number as-is. Null = the caller
// withheld/blocked their number (or the row was erased).
function formatCallerPhone(e164: string | null): string {
  if (!e164) return "—"
  const us = e164.match(/^\+1(\d{3})(\d{3})(\d{4})$/)
  if (us) return `(${us[1]}) ${us[2]}-${us[3]}`
  return e164
}

const sentLinkKindLabels: Record<SentLink["kind"], string> = {
  booking_link: "Booking link",
  payment_link: "Payment link",
}

// "Booking link texted to (408) 596-9197" — or, when delivery didn't
// confirm or the provider reported a problem later, the same statement plus a
// toned status so it stands out.
function deliveryStatement(link: SentLink): { verb: string; status: { text: string; tone: string } | null } {
  const sms = link.channel === "sms"
  if (link.delivery_status === "sent") {
    const problem = linkDeliveryProblem(link)
    return {
      verb: sms ? "texted" : "emailed",
      status: problem ? { text: problem, tone: "text-destructive" } : null,
    }
  }
  const verb = sms ? "text" : "email"
  switch (link.delivery_status) {
    case "gave_up":
      return { verb, status: { text: "not delivered", tone: "text-destructive" } }
    case "failed":
    case "unknown":
      return { verb, status: { text: "failed, retrying", tone: "text-amber-700" } }
    default:
      return { verb, status: { text: "pending", tone: "text-muted-foreground" } }
  }
}

function SentLinkRow({ link }: { link: SentLink }) {
  const [copied, setCopied] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const safe = /^https?:\/\//i.test(link.url)
  const recipient =
    link.channel === "sms" ? formatCallerPhone(link.recipient) : (link.recipient ?? "—")
  const { verb, status } = deliveryStatement(link)

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(link.url)
      setCopied(true)
      toast.success("Link copied")
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("Couldn't copy link")
    }
  }

  return (
    <li className="min-w-0">
      <h4 className="mb-4 flex items-center gap-1.5 text-sm font-semibold text-foreground">
        {sentLinkKindLabels[link.kind]}{link.delivery_status === "sent" ? " sent" : ""}
        <Tooltip open={helpOpen} onOpenChange={setHelpOpen}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`About ${sentLinkKindLabels[link.kind].toLowerCase()} validity`}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
                setHelpOpen(true)
              }}
            >
              <CircleHelp className="size-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-72 font-normal leading-relaxed" sideOffset={6}>
            {link.kind === "booking_link"
              ? "This link reflects availability when it was sent. Rates and availability may change, and the link may no longer work after the selected stay dates."
              : "Payment links may expire. If the reservation hold has expired or been cancelled, this link may no longer work."}
          </TooltipContent>
        </Tooltip>
      </h4>
      <p className="min-w-0 break-words text-sm text-card-foreground">
        {verb.charAt(0).toUpperCase() + verb.slice(1)} to {recipient}
        {status && <span className={status.tone} title={link.provider_delivery_error ? `Provider code ${link.provider_delivery_error}` : undefined}> · {status.text}</span>}
      </p>
      <div className="-ml-2.5 mt-1.5 flex flex-wrap items-center gap-1">
        {safe ? (
          <Button asChild variant="ghost" size="sm" className="text-primary">
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              title={link.url}
              aria-label={`Open ${sentLinkKindLabels[link.kind].toLowerCase()} for ${recipient} in a new tab`}
            >
              Open link
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">Preview unavailable</span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleCopy}
          title="Copy full link"
          aria-label={`Copy ${sentLinkKindLabels[link.kind].toLowerCase()} for ${recipient}`}
          className="text-muted-foreground"
        >
          {copied ? <Check className="size-3.5 text-primary" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </Button>
      </div>
    </li>
  )
}

// The exact links the agent sent the caller, so staff can open one and check
// it lands on the right room, dates and rate. Only http(s) URLs become
// anchors; other URL schemes remain available to copy.
function SentLinksPanel({ links }: { links: SentLink[] }) {
  if (links.length === 0) return null
  return (
    <div className="mb-6 w-fit max-w-full">
      <ul className="space-y-6">
        {links.map((link, idx) => (
          <SentLinkRow key={idx} link={link} />
        ))}
      </ul>
    </div>
  )
}

type TranscriptTurn = { speaker: "Agent" | "Guest" | "System"; text: string }

// Mirrors the backend (api/call_search.py): shorter search terms match call
// ids only, so there are no words to highlight.
const MIN_TEXT_SEARCH_LENGTH = 3

function textSearchTerm(search: string): string | null {
  const term = search.trim()
  return term.length >= MIN_TEXT_SEARCH_LENGTH ? term : null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// Wraps every case-insensitive occurrence of `term` in a <mark>.
function Highlighted({ text, term }: { text: string; term: string | null }) {
  if (!term) return <>{text}</>
  const parts = text.split(new RegExp(`(${escapeRegExp(term)})`, "gi"))
  return (
    <>
      {parts.map((part, idx) =>
        // split() with one capture group puts the matches at odd indexes.
        idx % 2 === 1 ? (
          <mark key={idx} className="rounded-sm bg-warning/30 px-0.5 text-inherit">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}

function SearchSnippet({ snippet, term }: { snippet: CallSearchSnippet; term: string | null }) {
  return (
    <p className="mt-1 line-clamp-2 whitespace-normal text-xs text-card-foreground">
      {snippet.speaker && (
        <span className="font-medium text-muted-foreground">
          {snippet.speaker === "guest" ? "Guest" : "Agent"}:{" "}
        </span>
      )}
      <Highlighted text={snippet.text} term={term} />
    </p>
  )
}

// The transcript turns, with the search term highlighted; on open the panel
// scrolls (itself, not the page) to the first match.
function TranscriptTurns({ turns, term }: { turns: TranscriptTurn[]; term: string | null }) {
  const containerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = containerRef.current
    const firstMatch = container?.querySelector("mark")
    if (!container || !firstMatch) return
    container.scrollTop =
      firstMatch.getBoundingClientRect().top - container.getBoundingClientRect().top - 16
  }, [turns, term])

  return (
    <div ref={containerRef} className="space-y-3 max-h-80 overflow-y-auto">
      {turns.map((line, idx) => (
        <div key={idx} className="flex gap-3">
          <span
            className={`text-xs font-medium px-2 py-1 rounded shrink-0 ${
              line.speaker === "Agent"
                ? "bg-primary/10 text-primary"
                : line.speaker === "Guest"
                  ? "bg-warning/10 text-warning"
                  : "bg-muted text-muted-foreground"
            }`}
          >
            {line.speaker}
          </span>
          <p className="text-sm text-card-foreground leading-relaxed whitespace-pre-line">
            <Highlighted text={line.text} term={term} />
          </p>
        </div>
      ))}
    </div>
  )
}

// The backend stores transcripts as "User: ..." / "Assistant: ..." lines
// (rendered by voice/agent/history.py; older rows were normalized to the same
// shape when stored). Unprefixed lines are continuations of the previous turn.
function parseTranscript(raw: string | null): TranscriptTurn[] {
  if (!raw) return []
  const turns: TranscriptTurn[] = []
  for (const line of raw.split("\n")) {
    const match = line.match(/^(User|Assistant):\s?(.*)$/)
    if (match) {
      turns.push({ speaker: match[1] === "User" ? "Guest" : "Agent", text: match[2] })
    } else if (turns.length > 0) {
      turns[turns.length - 1].text += `\n${line}`
    } else if (line.trim()) {
      turns.push({ speaker: "System", text: line })
    }
  }
  return turns
}

type TranscriptState = {
  loading: boolean
  turns: TranscriptTurn[] | null
  error: string | null
  hasRecording: boolean
  sentLinks: SentLink[]
  cancellation: CancellationState
  change: ReservationChangeState
}

// useSearchParams requires a Suspense boundary during prerender, so the page
// component just wraps the real one.
export default function CallLogPage() {
  return (
    <Suspense fallback={null}>
      <CallLogPageInner />
    </Suspense>
  )
}

function CallLogPageInner() {
  const { scope, scopeHotels, scopeLabel, scopeLines, setHotelId, loading: hotelLoading, accessState } = useHotel()
  // Which lines this scope has decides how much of the line split shows. Only
  // a scope with both lines gets the Line column and filter; a single-line
  // scope is pinned to its line (a sales-only hotel also drops the
  // reservation-outcome columns, filters and rate tiles, which are always
  // empty for sales calls).
  const bothLines = Boolean(scopeLines?.reservations && scopeLines?.sales)
  const salesOnly = Boolean(scopeLines && scopeLines.sales && !scopeLines.reservations)
  const reservationsOnly = Boolean(scopeLines && scopeLines.reservations && !scopeLines.sales)
  // The hotels this page spans: one, or an organization's accessible hotels.
  // Requests key on the joined ids so an org whose membership changed refetches.
  const scopeIds = scopeHotels.map((h) => h.hotel_id)
  const scopeKey = scopeIds.join(",")
  const portfolio = scope?.kind === "org"
  const hotelNames = new Map(scopeHotels.map((h) => [h.hotel_id, h.display_name]))
  // Rows render in their own hotel's zone so the displayed date agrees with
  // the (hotel-local) date filter and with the sales page — not the viewer's.
  const hotelZones = new Map(scopeHotels.map((h) => [h.hotel_id, h.timezone]))
  // Date presets are computed in hotel-local time; in portfolio mode the first
  // hotel's zone picks the preset's calendar dates, and the backend then
  // applies those dates per hotel in each hotel's own zone.
  const hotelTimezone = scopeHotels[0]?.timezone ?? null
  const { isPlatformAdmin } = useCurrentUser()

  // Filters can arrive via URL params (drill-through from the Not Booked
  // Reasons page); they seed the initial state only.
  const searchParams = useSearchParams()
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>(() => {
    const param = searchParams.get("outcome")
    if (param && outcomeFilterValues.has(param)) return param as OutcomeFilter
    // Older links narrowed on transfer through its own param, back when it was
    // a separate dropdown; those still land on the merged entries.
    const transferred = searchParams.get("transferred")
    if (transferred === "yes" || transferred === "true") return "transferred"
    if (transferred === "no" || transferred === "false") return "not_transferred"
    const cancellation = searchParams.get("cancellation")
    if (cancellation === "cancelled") return "cancellation_cancelled"
    if (cancellation === "attempted") return "cancellation_attempted"
    if (cancellation === "needs_verification") return "cancellation_needs_verification"
    return "all"
  })
  const [notBookedReasonFilter, setNotBookedReasonFilter] = useState(
    () => searchParams.get("not_booked_reason") ?? "all",
  )
  const [notBookedSubcategoryFilter, setNotBookedSubcategoryFilter] = useState(
    () => searchParams.get("not_booked_subcategory") ?? "all",
  )
  const [customFrom, setCustomFrom] = useState(() => searchParams.get("date_from") ?? "")
  const [customTo, setCustomTo] = useState(() => searchParams.get("date_to") ?? "")
  const [dateTimespan, setDateTimespan] = useState(() =>
    initialCallLogTimespan(new URLSearchParams(searchParams.toString())),
  )
  // Presets resolve here, not when picked: the default one is set before the
  // hotel, and so its timezone, has loaded. "All time" resolves to empty
  // dates, which the requests omit.
  const { start: dateFrom, end: dateTo } =
    dateTimespan === "custom"
      ? { start: customFrom, end: customTo }
      : rangeForTimespan(dateTimespan, hotelTimezone)
  // One box: a call id fragment or words said on the call. Deep links from
  // other pages pass a call id as `q`.
  const [search, setSearch] = useState(() => searchParams.get("q") ?? "")
  const [lineFilter, setLineFilter] = useState<"all" | CallLine>(() => {
    const param = searchParams.get("line")
    return param && lineFilterValues.has(param as CallLine) ? (param as CallLine) : "all"
  })
  const [modeFilter, setModeFilter] = useState<"all" | AgentMode>(() => {
    const param = searchParams.get("agent_mode")
    return param === "informational" || param === "bookings" ? param : "all"
  })
  const [callReasonFilter, setCallReasonFilter] = useState(() => {
    const reasons = searchParams.getAll("call_reason")
    return reasons.length === 1 ? reasons[0] : "all"
  })
  const [departmentFilter, setDepartmentFilter] = useState(
    () => searchParams.get("transfer_department") || "all",
  )
  // Filters with no dropdown of their own, set by a link from the
  // informational dashboard and shown as one removable chip.
  const [drilldown, setDrilldown] = useState(() => parseDrilldown(searchParams))
  const [offset, setOffset] = useState(0)
  const effectiveLine: "all" | CallLine = salesOnly
    ? "sales"
    : reservationsOnly
      ? "reservations"
      : lineFilter
  // The rate tiles always describe one line: sales calls never enter a
  // reservations denominator, so with "All lines" selected they still count
  // reservation calls only (the backend default) — say so on the tile.
  const statsNoun = effectiveLine === "sales" ? "sales calls" : "guest calls"

  // Debounce the search box so we query once the user pauses, not per keystroke.
  const debouncedSearch = useDebouncedValue(search, 300)
  // Highlights follow the settled term, so they match what the list shows.
  const highlightTerm = textSearchTerm(debouncedSearch)

  const selectDateTimespan = (value: string) => {
    // Custom starts from the dates in view.
    if (value === "custom") {
      setCustomFrom(dateFrom)
      setCustomTo(dateTo)
    }
    setDateTimespan(value)
  }

  // Custom ranges may be open-ended (only a from or only a to date), so
  // validate only when both ends are set and derive a label for the partials.
  const dateFilterError =
    dateTimespan === "custom" && dateFrom && dateTo ? dateRangeError(dateFrom, dateTo) : null
  const dateFilterLabel =
    dateTimespan === "custom" && !(dateFrom && dateTo)
      ? dateFrom
        ? `From ${formatShortDate(dateFrom)}`
        : dateTo
          ? `Until ${formatShortDate(dateTo)}`
          : "Custom range"
      : undefined

  const [expandedRow, setExpandedRow] = useState<string | null>(null)

  // Subcategory options come from the backend taxonomy (same source the
  // reporting pages use), scoped to the selected category. Non-fatal on
  // failure — the dropdown just stays empty, so the error is ignored.
  const { data: taxonomy } = useSWR(["call-log-taxonomy"] as const, () =>
    fetchNotBookedTaxonomy().then((response) => response.categories),
  )
  const subcategoryOptions =
    (taxonomy ?? []).find((c) => c.name === notBookedReasonFilter)?.subcategories ?? []
  // The closed list informational calls are classified into, in display order.
  const { data: callReasons } = useSWR(["call-log-call-reasons"] as const, () =>
    fetchCallReasons().then((response) => response.reasons),
  )
  const callReasonGroups = Array.from(new Set((callReasons ?? []).map((r) => r.group)))

  const { data: departments } = useSWR(
    scopeKey ? (["call-log-departments", scopeKey] as const) : null,
    ([, ids]) => fetchCallDepartments({ hotel_id: ids.split(",") }),
  )
  // A picked department stays listed when the hotel in view has none by that
  // name, so the filter is always visible and can be cleared.
  const departmentOptions = [...(departments ?? [])]
  if (departmentFilter !== "all" && !departmentOptions.includes(departmentFilter)) {
    departmentOptions.push(departmentFilter)
  }

  // A sales-only scope hides the outcome / not-booked controls, so their
  // state must not reach the request either: a filter picked on a
  // reservations hotel would otherwise silently empty this log with nothing
  // on screen to explain or clear it. The state itself is kept, so switching
  // back to a reservations scope restores the user's filters.
  const appliedOutcomeFilter: OutcomeFilter = salesOnly ? "all" : outcomeFilter
  const appliedReasonFilter = salesOnly ? "all" : notBookedReasonFilter
  const appliedSubcategoryFilter = salesOnly ? "all" : notBookedSubcategoryFilter
  // Likewise the informational filters never reach a sales view.
  const guestView = effectiveLine !== "sales"
  const appliedModeFilter: "all" | AgentMode = guestView ? modeFilter : "all"
  const appliedCallReasonFilter = guestView ? callReasonFilter : "all"
  const appliedDrilldown = guestView ? drilldown : NO_DRILLDOWN
  const appliedDrilldownLabel = drilldownLabel(appliedDrilldown)

  // Any filter or hotel change restarts pagination from the first page.
  useEffect(() => {
    setOffset(0)
    setExpandedRow(null)
  }, [scopeKey, appliedOutcomeFilter, appliedReasonFilter, appliedSubcategoryFilter, appliedModeFilter, appliedCallReasonFilter, departmentFilter, appliedDrilldown, dateFrom, dateTo, debouncedSearch, effectiveLine])

  const listKey = scopeKey
    ? ([
        "call-log",
        scopeKey,
        offset,
        appliedOutcomeFilter,
        appliedReasonFilter,
        appliedSubcategoryFilter,
        dateFrom,
        dateTo,
        debouncedSearch,
        effectiveLine,
        appliedModeFilter,
        appliedCallReasonFilter,
        appliedDrilldown,
        departmentFilter,
      ] as const)
    : null
  const {
    data: page,
    isValidating: loading,
    error: errorRaw,
    mutate: refreshCalls,
  } = useScopedSWR(scopeKey || null, listKey, ([, ids, off, filter, reason, subcategory, from, to, q, line, mode, callReason, drill, department]) =>
    fetchCalls({
      hotel_id: ids.split(","),
      limit: PAGE_SIZE,
      offset: off,
      ...outcomeFilterParams(filter),
      not_booked_reason: reason === "all" ? undefined : reason,
      not_booked_subcategory: subcategory === "all" ? undefined : subcategory,
      date_from: from || undefined,
      date_to: to || undefined,
      q: q.trim() || undefined,
      line: line === "all" ? undefined : line,
      agent_mode: mode === "all" ? undefined : mode,
      call_reason: callReason === "all" ? drill.reasons : callReason,
      kb_suggestion_id: drill.kbSuggestionId ?? undefined,
      kb_led_to_transfer: drill.kbLedToTransfer || undefined,
      transfer_department: department === "all" ? undefined : department,
    }),
  )
  const error = errorRaw ? describeApiError(errorRaw) : null

  // Tiles describe the whole period (hotel + date range only), so they don't
  // move when the outcome / reason / search filters change. Non-fatal: on
  // failure the rate tiles just show "—".
  // The tiles follow the line filter (omitted = reservations, the backend
  // default) so a sales-line view counts sales calls.
  const { data: stats, mutate: refreshStats } = useScopedSWR(
    scopeKey || null,
    scopeKey ? (["call-log-stats", scopeKey, dateFrom, dateTo, effectiveLine] as const) : null,
    ([, ids, from, to, line]) =>
      fetchCallStats({
        hotel_id: ids.split(","),
        date_from: from || undefined,
        date_to: to || undefined,
        line: line === "all" ? undefined : line,
      }),
  )

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([refreshCalls(), refreshStats()])
    } finally {
      setRefreshing(false)
    }
  }

  // Cached per call id, so re-expanding a previously viewed row (even after
  // navigating away and back) shows the transcript instantly.
  const {
    data: loadedDetail,
    isLoading: transcriptLoading,
    error: transcriptErrorRaw,
  } = useSWR(expandedRow ? (["call-transcript", expandedRow] as const) : null, ([, id]) =>
    fetchCallDetail(id),
  )
  // Only the expanded call's own detail may fill its panels and player.
  const transcriptDetail = loadedDetail?.id === expandedRow ? loadedDetail : undefined
  const transcriptForExpandedRow: TranscriptState | null = expandedRow
    ? {
        loading: transcriptLoading,
        turns: transcriptDetail ? parseTranscript(transcriptDetail.transcript) : null,
        error: transcriptErrorRaw ? describeApiError(transcriptErrorRaw) : null,
        hasRecording: transcriptDetail?.has_recording ?? false,
        sentLinks: transcriptDetail?.sent_links ?? [],
        cancellation: {
          outcome: transcriptDetail?.cancellation_outcome ?? null,
          status: transcriptDetail?.cancellation_status ?? null,
          needsVerification: transcriptDetail?.cancellation_needs_verification ?? false,
          extractionFailed: transcriptDetail?.cancellation_extraction_failed ?? false,
          attempts: transcriptDetail?.cancellation_attempts ?? [],
        },
        change: {
          outcome: transcriptDetail?.change_outcome ?? null,
          status: transcriptDetail?.change_status ?? null,
          needsVerification: transcriptDetail?.change_needs_verification ?? false,
          extractionFailed: transcriptDetail?.change_extraction_failed ?? false,
          changes: transcriptDetail?.reservation_changes ?? [],
        },
      }
    : null

  const toggleRow = (id: string) => {
    setExpandedRow((prev) => (prev === id ? null : id))
  }

  // Deletion is a two-step flow: the row's "x" only stages the call here
  // (opening the confirmation dialog); the actual DELETE fires from the
  // dialog's confirm action.
  const [pendingDelete, setPendingDelete] = useState<CallListItem | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const confirmDelete = async () => {
    if (!pendingDelete) return
    const call = pendingDelete
    setPendingDelete(null)
    setDeletingId(call.id)
    try {
      await deleteCall(call.id)
      setExpandedRow((prev) => (prev === call.id ? null : prev))
      toast.success("Call deleted")
      await refreshCalls()
    } catch (err) {
      toast.error(describeApiError(err))
    } finally {
      setDeletingId(null)
    }
  }

  const items = page?.items ?? []
  const total = page?.total ?? 0
  // A search's count stops at a cap; the total is then a lower bound.
  const totalCapped = page?.total_capped ?? false
  const totalLabel = `${total.toLocaleString()}${totalCapped ? "+" : ""}`
  const statsTotal = stats?.total_calls ?? 0
  // Bookable = every call that had a verdict other than not_bookable. Pending
  // calls have no verdict yet, so they're left out of the denominator.
  const bookableCount = stats ? stats.booked + stats.link_sent + stats.not_booked : 0
  // Which guest-line agents the calls in view ran under decides what the page
  // shows: booking outcomes and not-booked reasons mean nothing on an
  // informational call, and the reverse. The tiles' counts are the source
  // (they span the whole period); the rows on screen cover the moment before
  // the counts arrive.
  const informationalCount = stats?.informational_calls ?? 0
  const hasInformational =
    informationalCount > 0 || items.some((call) => call.agent_mode === "informational")
  const hasBookings = stats
    ? statsTotal > informationalCount
    : items.some((call) => call.line !== "sales" && call.agent_mode !== "informational")
  const informationalOnly = hasInformational && !hasBookings
  const mixedModes = hasInformational && hasBookings
  // Dashboard links always ask for informational calls. With no bookings calls
  // in view that narrows nothing, so it is neither shown nor counted as a filter.
  const showModeFilter =
    guestView && (modeFilter === "informational" ? hasBookings : modeFilter === "bookings" || mixedModes)
  const hasFilters =
    appliedOutcomeFilter !== "all" ||
    appliedReasonFilter !== "all" ||
    appliedSubcategoryFilter !== "all" ||
    (showModeFilter && modeFilter !== "all") ||
    appliedCallReasonFilter !== "all" ||
    departmentFilter !== "all" ||
    appliedDrilldownLabel !== null ||
    dateTimespan !== CALL_LOG_DEFAULT_TIMESPAN ||
    search.trim() !== "" ||
    (bothLines && lineFilter !== "all")
  // Assessed bookings-agent calls only, so informational calls on a mixed
  // scope never dilute the bookable rate.
  const decidedCount = stats ? statsTotal - informationalCount - stats.pending : 0
  const reasonHeader = informationalOnly
    ? "Call Reasons"
    : mixedModes
      ? "Reason"
      : "Not Booked Reason"
  // Cancellation reporting appears only once the period has cancellation
  // activity (the tile and the filter entries); an active cancellation filter
  // keeps its entries so the dropdown can still show and clear it.
  const cancellationCalls = stats ? stats.cancelled + stats.cancellation_attempted : 0
  const showCancellationFilter = cancellationCalls > 0 || isCancellationChoice(outcomeFilter)
  // Likewise for reservation changes; an older backend counts none.
  const changeCalls = stats
    ? (stats.changed ?? 0) + (stats.change_attempted ?? 0) + (stats.change_needs_verification ?? 0)
    : 0
  const showChangeFilter = changeCalls > 0 || isChangeChoice(outcomeFilter)

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />

      <main className="app-content flex-1 p-8">
        {/* Header */}
        <div className="flex items-start justify-between mb-8">
          <div>
            <p className="app-eyebrow mb-2">Conversations</p>
            <h1 className="text-2xl font-semibold text-foreground">Call log</h1>
            <p className="text-sm text-muted-foreground">Every conversation. All the context you need.</p>
            {scopeLabel && (
              <p className="text-sm text-muted-foreground mt-1">{scopeLabel}</p>
            )}
          </div>
          <RefreshButton onRefresh={handleRefresh} refreshing={refreshing} />
        </div>

        {/* Stats Summary */}
        <div className="flex flex-wrap gap-4 mb-6">
          <StatTile
            icon={Phone}
            value={totalLabel}
            label={hasFilters ? "Matching Calls" : "Total Calls"}
          />
          {/* Booking tiles are reservation concepts; a sales call never
              books or gets a link, so they would sit at 0% on a sales view. */}
          {effectiveLine !== "sales" && hasInformational && (
            <>
              <StatTile
                icon={MessagesSquare}
                value={
                  stats
                    ? (sharePercent(stats.answered, informationalCount) ??
                      stats.answered.toLocaleString())
                    : "—"
                }
                label="Answered without staff"
                detail={
                  stats
                    ? `${stats.answered} of ${informationalCount} ${informationalCount === 1 ? "call" : "calls"}`
                    : undefined
                }
              />
              <StatTile
                icon={MessageCircleQuestion}
                value={(stats?.knowledge_gaps ?? 0).toLocaleString()}
                label="Knowledge gaps"
                detail="Hotel questions the agent could not answer"
              />
            </>
          )}
          {effectiveLine !== "sales" && !informationalOnly && (
            <>
              <StatTile
                icon={CalendarCheck}
                value={formatRate(bookableCount, decidedCount)}
                label="Bookable"
                detail={stats ? `${bookableCount} of ${decidedCount} assessed ${statsNoun}` : undefined}
              />
              <StatTile
                icon={Link2}
                value={formatRate(stats?.link_sent ?? 0, bookableCount)}
                label="Link Sent"
                detail={stats ? `${stats.link_sent} of ${bookableCount} bookable` : undefined}
              />
              {/* Hidden until the first attributed booking so an empty 0% tile
                  doesn't sit on the page while PMS attribution is new. */}
              {stats && stats.booked >= 1 && (
                <StatTile
                  icon={BadgeCheck}
                  value={formatRate(stats.booked, statsTotal - informationalCount)}
                  label="Booked"
                  detail={`${stats.booked} of ${statsTotal - informationalCount} ${statsNoun}`}
                />
              )}
            </>
          )}
          <StatTile
            icon={PhoneForwarded}
            value={formatRate(stats?.transferred ?? 0, statsTotal)}
            label="Transferred"
            detail={stats ? `${stats.transferred} of ${statsTotal} ${statsNoun}` : undefined}
          />
          {stats && cancellationCalls > 0 && (
            <StatTile
              icon={CalendarX}
              value={stats.cancelled.toLocaleString()}
              label="Cancelled"
              detail={[
                `${stats.cancellation_attempted} more attempted`,
                ...(stats.cancellation_needs_verification > 0
                  ? [`${stats.cancellation_needs_verification} to verify`]
                  : []),
              ].join(" · ")}
            />
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-4 mb-6">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by keyword or call ID"
              aria-label="Search by keyword or call ID"
              className="w-72 bg-card border-border pl-9 pr-8 text-sm"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                title="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          {bothLines && (
            <Select
              value={lineFilter}
              onValueChange={(value) => setLineFilter(value as "all" | CallLine)}
            >
              <SelectTrigger className="w-40 bg-card border-border">
                <SelectValue placeholder="All lines" />
              </SelectTrigger>
              <SelectContent>
                {lineFilterOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {showModeFilter && (
            <Select
              value={modeFilter}
              onValueChange={(value) => setModeFilter(value as "all" | AgentMode)}
            >
              <SelectTrigger className="w-48 bg-card border-border">
                <SelectValue placeholder="All guest calls" />
              </SelectTrigger>
              <SelectContent>
                {modeFilterOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {/* Outcome and not-booked filters narrow on reservation analytics;
              a sales-only scope has none. */}
          {!salesOnly && (
            <>
              <Select
                value={outcomeFilter}
                onValueChange={(value) => setOutcomeFilter(value as OutcomeFilter)}
              >
                <SelectTrigger className="w-44 bg-card border-border">
                  <SelectValue placeholder="All outcomes" />
                </SelectTrigger>
                <SelectContent>
                  {outcomeFilterOptions
                    .filter((option) => showCancellationFilter || !isCancellationChoice(option.value))
                    .filter((option) => showChangeFilter || !isChangeChoice(option.value))
                    .filter(
                      (option) =>
                        option.value === outcomeFilter ||
                        !option.for ||
                        (option.for === "informational" ? hasInformational : !informationalOnly),
                    )
                    .map((option) => (
                      <Fragment key={option.value}>
                        {(option.value === firstInformationalTag ||
                          option.value === firstTransferChoice ||
                          option.value === firstCancellationChoice ||
                          option.value === firstChangeChoice) && <SelectSeparator />}
                        <SelectItem value={option.value}>{option.label}</SelectItem>
                      </Fragment>
                    ))}
                </SelectContent>
              </Select>
              {(hasInformational || callReasonFilter !== "all") && (
                <Select
                  value={callReasonFilter}
                  onValueChange={(value) => {
                    setCallReasonFilter(value)
                    // One reason replaces the several a link came with.
                    setDrilldown((prev) => ({ ...prev, reasons: [] }))
                  }}
                >
                  <SelectTrigger className="w-56 bg-card border-border">
                    <SelectValue placeholder="Call reasons" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Call reasons</SelectItem>
                    {callReasonGroups.map((group) => (
                      <SelectGroup key={group}>
                        <SelectLabel>{group}</SelectLabel>
                        {(callReasons ?? [])
                          .filter((reason) => reason.group === group)
                          .map((reason) => (
                            <SelectItem key={reason.name} value={reason.name}>
                              {reason.name}
                            </SelectItem>
                          ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {(!informationalOnly || notBookedReasonFilter !== "all") && (
              <Select
                value={notBookedReasonFilter}
                onValueChange={(value) => {
                  setNotBookedReasonFilter(value)
                  setNotBookedSubcategoryFilter("all")
                }}
              >
                <SelectTrigger className="w-52 bg-card border-border">
                  <SelectValue placeholder="Not booked reasons" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Not booked reasons</SelectItem>
                  {notBookedReasonOptions.map((reason) => (
                    <SelectItem key={reason} value={reason}>
                      {reason}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              )}
              {notBookedReasonFilter !== "all" && subcategoryOptions.length > 0 && (
                <Select
                  value={notBookedSubcategoryFilter}
                  onValueChange={setNotBookedSubcategoryFilter}
                >
                  <SelectTrigger className="w-64 bg-card border-border">
                    <SelectValue placeholder="All subcategories" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All subcategories</SelectItem>
                    {subcategoryOptions.map((sub) => (
                      <SelectItem key={sub} value={sub}>
                        {sub}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </>
          )}

          {departmentOptions.length > 0 && (
            <Select value={departmentFilter} onValueChange={setDepartmentFilter}>
              <SelectTrigger className="w-44 bg-card border-border" aria-label="Department">
                <SelectValue placeholder="All departments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All departments</SelectItem>
                {departmentOptions.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {/* Call-date range */}
          <DateRangeFilter
            variant="toolbar"
            timespan={dateTimespan}
            range={{ start: dateFrom, end: dateTo }}
            customStart={dateFrom}
            customEnd={dateTo}
            rangeError={dateFilterError}
            label={dateFilterLabel}
            onSelectTimespan={selectDateTimespan}
            onCustomStart={setCustomFrom}
            onCustomEnd={setCustomTo}
          />

          {appliedDrilldownLabel && (
            <button
              type="button"
              onClick={() => setDrilldown(NO_DRILLDOWN)}
              aria-label={`Remove filter: ${appliedDrilldownLabel}`}
              className="inline-flex items-center gap-2 rounded-full bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground hover:bg-accent/70"
            >
              {appliedDrilldownLabel} <X className="size-3.5" />
            </button>
          )}

          {hasFilters && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setOutcomeFilter("all")
                setNotBookedReasonFilter("all")
                setNotBookedSubcategoryFilter("all")
                setModeFilter("all")
                setCallReasonFilter("all")
                setDepartmentFilter("all")
                setDrilldown(NO_DRILLDOWN)
                setDateTimespan(CALL_LOG_DEFAULT_TIMESPAN)
                setSearch("")
              }}
              className="text-muted-foreground hover:text-foreground"
            >
              Clear filters
            </Button>
          )}
        </div>

        {/* Calls Table */}
        <Card className="overflow-hidden border-border py-0">
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full">
              <thead className="bg-muted/50 [&_th]:whitespace-nowrap">
                <tr className="text-left text-xs text-muted-foreground uppercase tracking-wide border-b border-border">
                  <th className="p-4 font-medium">Date</th>
                  {portfolio && <th className="p-4 font-medium">Hotel</th>}
                  <th className="p-4 font-medium">Caller</th>
                  {bothLines && <th className="p-4 font-medium">Line</th>}
                  <th className="p-4 font-medium">Call ID</th>
                  <th className="p-4 font-medium">Duration</th>
                  <th className="p-4 font-medium">Outcome</th>
                  <th className="p-4 font-medium">Department</th>
                  {!salesOnly && <th className="p-4 font-medium">{reasonHeader}</th>}
                  <th className="p-4 font-medium">Notes</th>
                  {isPlatformAdmin && (
                    <th className="p-4 font-medium">
                      <span className="sr-only">Delete</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="text-sm">
                {items.map((call) => {
                  const startedAt = parseUtc(call.created_at)
                  const callHotelId = call.hotel_id
                  const transcript = expandedRow === call.id ? transcriptForExpandedRow : null
                  return (
                    <Fragment key={call.id}>
                      <tr
                        onClick={() => toggleRow(call.id)}
                        className={`border-b border-border hover:bg-muted/50 transition-colors cursor-pointer ${expandedRow === call.id ? "bg-muted/30" : ""}`}
                      >
                        <td className="p-4 whitespace-nowrap font-medium text-card-foreground">
                          <div className="flex items-center gap-2">
                            {expandedRow === call.id ? (
                              <ChevronUp className="w-4 h-4 text-muted-foreground" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-muted-foreground" />
                            )}
                            {formatCallStart(
                              startedAt,
                              (call.hotel_id && hotelZones.get(call.hotel_id)) || undefined,
                            )}
                          </div>
                        </td>
                        {portfolio && (
                          <td className="p-4 whitespace-nowrap">
                            <span className="inline-flex items-center rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
                              {(call.hotel_id && hotelNames.get(call.hotel_id)) ?? call.hotel_id ?? "—"}
                            </span>
                          </td>
                        )}
                        <td className="p-4 text-card-foreground tabular-nums whitespace-nowrap">
                          {formatCallerPhone(call.caller_phone_e164)}
                        </td>
                        {bothLines && (
                          <td className="p-4">
                            <LineBadge
                              line={call.line}
                              agentMode={call.agent_mode}
                              showMode={mixedModes}
                            />
                          </td>
                        )}
                        <td className="p-4">
                          <CopyableCallId callId={call.provider_call_id} />
                        </td>
                        <td className="p-4 whitespace-nowrap text-muted-foreground">
                          {formatDuration(call.duration_seconds)}
                        </td>
                        <td className="p-4">
                          {call.line === "sales" ? (
                            callHotelId ? (
                              <Link
                                href={`/sales-inquiries?${new URLSearchParams({ hotel_id: callHotelId, call_id: call.provider_call_id })}`}
                                onClick={(event) => {
                                  // Client-side navigation preserves the current hotel provider,
                                  // so explicitly scope the inquiry view to this call's hotel.
                                  event.stopPropagation()
                                  setHotelId(callHotelId)
                                }}
                                className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
                              >
                                View inquiry
                                <ExternalLink className="size-3.5" aria-hidden="true" />
                              </Link>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )
                          ) : call.agent_mode === "informational" ? (
                            <div className="flex items-center gap-1.5">
                              <span className="shrink-0">
                                <OutcomeBadge outcome={call.outcome} />
                              </span>
                              {call.analytics?.knowledge_gap && <CompactKnowledgeGap />}
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <OutcomeBadge outcome={call.outcome} />
                              {call.transferred && (
                                <TransferBadge department={call.transfer_department_name} />
                              )}
                              <CancellationBadges
                                outcome={call.cancellation_outcome}
                                status={call.cancellation_status}
                                needsVerification={call.cancellation_needs_verification}
                              />
                              <ReservationChangeBadges
                                outcome={call.change_outcome ?? null}
                                status={call.change_status ?? null}
                                needsVerification={call.change_needs_verification ?? false}
                              />
                            </div>
                          )}
                        </td>
                        <td className="p-4 whitespace-nowrap text-card-foreground">
                          {(call.transferred && call.transfer_department_name) || (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        {!salesOnly && (
                          <td className="p-4">
                            {call.analytics?.call_reason ? (
                              <CallReasonsCell reasons={callReasonsOf(call)} />
                            ) : call.analytics?.not_booked_reason_category ? (
                              <span className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
                                {call.analytics.not_booked_reason_category}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        )}
                        <td className="p-4 text-muted-foreground max-w-xs">
                          <p className="truncate">
                            {call.summary ? <Highlighted text={call.summary} term={highlightTerm} /> : "—"}
                          </p>
                          {call.match_snippet && (
                            <SearchSnippet snippet={call.match_snippet} term={highlightTerm} />
                          )}
                        </td>
                        {isPlatformAdmin && (
                          <td className="p-4">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Delete call ${call.provider_call_id}`}
                              title="Delete call"
                              disabled={deletingId !== null}
                              onClick={(e) => {
                                // The row's own click expands the transcript.
                                e.stopPropagation()
                                setPendingDelete(call)
                              }}
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            >
                              {deletingId === call.id ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <X className="w-4 h-4" />
                              )}
                            </Button>
                          </td>
                        )}
                      </tr>
                      {expandedRow === call.id && (
                        <tr key={`${call.id}-transcript`} className="bg-muted/20">
                          <td colSpan={(isPlatformAdmin ? 9 : 8) + (portfolio ? 1 : 0) + (bothLines ? 1 : 0) - (salesOnly ? 1 : 0)} className="p-0">
                            <div className="p-6 border-b border-border">
                              {transcript?.hasRecording && (
                                <div className="mb-6">
                                  <h4 className="text-sm font-semibold text-foreground mb-3">
                                    Recording
                                  </h4>
                                  <CallRecordingPlayer callId={call.id} />
                                </div>
                              )}
                              {transcript && !transcript.loading && !transcript.error && (
                                <>
                                  <CancellationPanel cancellation={transcript.cancellation} />
                                  <ReservationChangePanel change={transcript.change} />
                                  <SentLinksPanel links={transcript.sentLinks} />
                                </>
                              )}
                              <CallReasonPanel call={call} />
                              <CallQuestionsPanel analytics={transcriptDetail?.analytics} />
                              <h4 className="text-sm font-semibold text-foreground mb-4">
                                Call Transcript
                              </h4>
                              {transcript?.loading ? (
                                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                  Loading transcript…
                                </div>
                              ) : transcript?.error ? (
                                <p className="text-sm text-destructive">{transcript.error}</p>
                              ) : transcript?.turns && transcript.turns.length > 0 ? (
                                <TranscriptTurns turns={transcript.turns} term={highlightTerm} />
                              ) : (
                                <p className="text-sm text-muted-foreground">
                                  No transcript available for this call.
                                </p>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>

            {loading || hotelLoading ? (
              <div className="p-8 flex items-center justify-center gap-2 text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading calls…
              </div>
            ) : error ? (
              <div className="p-8 text-center text-destructive">{error}</div>
            ) : scopeIds.length === 0 ? (
              <div className="p-8 text-center text-muted-foreground">
                {accessState === "no-access"
                  ? "Your account isn't set up for any hotels yet. Contact Resonata to have your account configured."
                  : "Select a hotel to view its calls."}
              </div>
            ) : items.length === 0 ? (
              <div className="p-8 text-center text-muted-foreground">
                {debouncedSearch.trim()
                  ? `No calls match "${debouncedSearch.trim()}"${hasFilters ? " with these filters" : ""}.`
                  : hasFilters
                    ? "No calls found matching your criteria."
                    : "No calls in the last 30 days."}
                {dateTimespan !== ALL_TIME && (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => selectDateTimespan(ALL_TIME)}
                  >
                    Look at all time
                  </Button>
                )}
              </div>
            ) : null}
          </CardContent>
        </Card>

        {/* Pagination */}
        <div className="flex flex-wrap gap-3 items-center justify-between mt-4 text-sm text-muted-foreground">
          <span>
            {total > 0
              ? `Showing ${(offset + 1).toLocaleString()}–${(offset + items.length).toLocaleString()} of ${totalLabel} calls`
              : "Showing 0 calls"}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              <ChevronLeft className="w-4 h-4" />
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1"
              // Past a capped total, a full page means more may follow.
              disabled={
                (totalCapped ? items.length < PAGE_SIZE : offset + PAGE_SIZE >= total) || loading
              }
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Delete confirmation — one shared dialog; the "x" buttons only stage
            a call into pendingDelete, so deletion always passes through here. */}
        <AlertDialog
          open={pendingDelete !== null}
          onOpenChange={(open) => {
            if (!open) setPendingDelete(null)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this call?</AlertDialogTitle>
              <AlertDialogDescription>
                {pendingDelete && (
                  <>
                    This permanently deletes the call from{" "}
                    {parseUtc(pendingDelete.created_at).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}{" "}
                    (Call ID{" "}
                    <span className="font-mono text-xs">{pendingDelete.provider_call_id}</span>
                    ), including its transcript, recording, analytics, and survey
                    responses. This cannot be undone.
                  </>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => void confirmDelete()}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                Delete call
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </main>
    </div>
  )
}

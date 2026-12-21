"use client"

import { Suspense, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import useSWR, { useSWRConfig } from "swr"
import { toast } from "sonner"
import {
  AlertTriangle,
  BookOpenCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Lightbulb,
  Loader2,
  PhoneForwarded,
  RotateCcw,
  X,
} from "lucide-react"

import { RefreshButton } from "@/components/refresh-button"
import { Sidebar } from "@/components/sidebar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { OptionSelect } from "@/components/ui/option-select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  ApiError,
  type KbSuggestion,
  type KbSuggestionCounts,
  type KbSuggestionStatus,
  fetchKbSuggestionOccurrences,
  fetchKbSuggestions,
  updateKbSuggestionStatus,
} from "@/lib/api"
import { useHotel } from "@/lib/hotel-context"
import { useCurrentUser } from "@/lib/current-user-context"
import { kbSuggestionCountsKey, knowledgeBaseHref } from "@/lib/kb-suggestions"
import {
  WebsiteSuggestionsPanel,
  useWebsiteOverview,
} from "@/components/knowledge-suggestions/website-suggestions"

// Where suggestions come from: callers' unanswered questions, the weekly
// website check, or (platform admins, while onboarding) the first website
// review. `?source=website` opens the website list.
type SuggestionSource = "callers" | "website" | "first_review"

// "confirm" is not a status of its own: it is the open suggestions of kind
// "confirm" — things the agent told callers the hotel does not have, while the
// knowledge base says nothing either way. They share the open list's request
// and are split from the open gaps here.
type SuggestionTab = KbSuggestionStatus | "confirm" | "verify" | "incorrect"

const STATUS_TABS: { value: SuggestionTab; label: string }[] = [
  { value: "open", label: "Missing info" },
  { value: "verify", label: "Verify answers" },
  { value: "incorrect", label: "Answer issues" },
  { value: "confirm", label: "Please confirm" },
  { value: "resolved", label: "Resolved" },
  { value: "confirmed_absent", label: "Not offered" },
  { value: "dismissed", label: "Dismissed" },
]

type SuggestionSort = "most_asked" | "most_recent"

const SORT_OPTIONS: { value: SuggestionSort; label: string }[] = [
  { value: "most_asked", label: "Most asked" },
  { value: "most_recent", label: "Most recent" },
]

// Each sort breaks its ties with the other one.
function compareSuggestions(sort: SuggestionSort) {
  return (a: KbSuggestion, b: KbSuggestion) => {
    const byCount = b.occurrence_count - a.occurrence_count
    const byDate = Date.parse(b.last_asked_at) - Date.parse(a.last_asked_at)
    return sort === "most_asked" ? byCount || byDate : byDate || byCount
  }
}

const EMPTY_MESSAGES: Record<SuggestionTab, string> = {
  open:
    "No suggestions right now. As calls come in, questions your agent couldn't answer show up here, with what to add to your knowledge base so it can answer them next time.",
  verify: "No unsupported answers to verify.",
  incorrect: "No answers flagged for conflicting with or missing documented information.",
  confirm:
    "Nothing to confirm. When a caller asks about something your knowledge base doesn't mention and your agent says you don't have it, it shows up here so you can tell us whether that's right.",
  resolved: "Nothing has been marked as done yet.",
  confirmed_absent: "Nothing confirmed as not offered yet.",
  dismissed: "No dismissed suggestions.",
}

const ACTION_TOASTS: Record<KbSuggestionStatus, string> = {
  open: "Suggestion reopened",
  resolved: "Marked as done",
  dismissed: "Suggestion dismissed",
  confirmed_absent: "Confirmed as not offered",
}

function statusOfTab(tab: SuggestionTab): KbSuggestionStatus {
  return tab === "confirm" || tab === "verify" || tab === "incorrect" ? "open" : tab
}

const OCCURRENCES_PER_PAGE = 10

function listKey(hotelId: string, status: KbSuggestionStatus) {
  return ["kb-suggestions", hotelId, status] as const
}

// useSearchParams requires a Suspense boundary during prerender, so the page
// component just wraps the real one.
export default function KnowledgeSuggestionsPage() {
  return (
    <Suspense fallback={null}>
      <KnowledgeSuggestionsPageInner />
    </Suspense>
  )
}

function KnowledgeSuggestionsPageInner() {
  const { hotelId, hotels, loading: hotelLoading, error: hotelError, accessState } = useHotel()
  const { mutate: globalMutate } = useSWRConfig()
  // A link may name the tab to open (`?tab=confirm`).
  const searchParams = useSearchParams()
  const [tab, setTab] = useState<SuggestionTab>(
    () => STATUS_TABS.find((t) => t.value === searchParams.get("tab"))?.value ?? "open",
  )
  const status = statusOfTab(tab)
  const { isPlatformAdmin } = useCurrentUser()
  const [source, setSource] = useState<SuggestionSource>(() => {
    const requested = searchParams.get("source")
    return requested === "website" || requested === "first_review" ? requested : "callers"
  })
  const router = useRouter()
  const pathname = usePathname()
  // Keep the chosen list in the address, so the page reopens on it after a
  // reload or a refetch and the link can be shared.
  const changeSource = (next: SuggestionSource) => {
    setSource(next)
    const params = new URLSearchParams(searchParams.toString())
    if (next === "callers") params.delete("source")
    else params.set("source", next)
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }
  const { data: website } = useWebsiteOverview(hotelId)
  const firstReviewVisible = isPlatformAdmin && website?.onboarding_status === "first_review"
  // Fall back to the website list once onboarding closes (or for non-admins).
  const activeSource: SuggestionSource =
    source === "first_review" && website && !firstReviewVisible ? "website" : source
  const [sort, setSort] = useState<SuggestionSort>("most_asked")
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // The suggestion whose status change is in flight (disables its buttons).
  const [pendingId, setPendingId] = useState<string | null>(null)

  useEffect(() => {
    setExpanded(new Set())
  }, [hotelId, tab])

  const { data, isLoading, error, mutate } = useSWR(
    hotelId ? listKey(hotelId, status) : null,
    ([, hid, st]) => fetchKbSuggestions({ hotel_id: hid, status: st }),
    { refreshInterval: 30000 },
  )

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await mutate()
    } finally {
      setRefreshing(false)
    }
  }

  const changeStatus = async (suggestion: KbSuggestion, next: KbSuggestionStatus) => {
    if (!hotelId) return
    setPendingId(suggestion.id)
    try {
      const counts = await updateKbSuggestionStatus(hotelId, suggestion.id, next)
      // Drop the card from the current tab right away, then refetch every
      // tab's list and the sidebar badge.
      await mutate(
        (current) =>
          current
            ? { ...current, items: current.items.filter((s) => s.id !== suggestion.id), counts }
            : current,
        { revalidate: false },
      )
      // The PATCH answers with the caller-question counts; keep the website
      // count the badge also shows.
      void globalMutate(
        kbSuggestionCountsKey(hotelId),
        (prev: KbSuggestionCounts | undefined) => ({
          ...counts,
          website_open: counts.website_open ?? prev?.website_open,
        }),
        { revalidate: false },
      )
      void globalMutate(
        (key) => Array.isArray(key) && key[0] === "kb-suggestions" && key[1] === hotelId,
      )
      toast.success(ACTION_TOASTS[next])
    } catch (e) {
      toast.error(describeError(e))
    } finally {
      setPendingId(null)
    }
  }

  const hotelName = hotels.find((h) => h.hotel_id === hotelId)?.display_name ?? null
  const counts = data && {
    ...data.counts,
    open: Math.max(0, data.counts.open - (data.verify ?? 0) - (data.incorrect ?? 0)),
    verify: data.verify ?? 0,
    incorrect: data.incorrect ?? 0,
  }
  const activity = data?.activity
  const items = (data?.items ?? [])
    .filter(
      (s) => status !== "open" || s.kind === (tab === "open" ? "gap" : tab),
    )
    .sort(compareSuggestions(sort))

  // A link may name one suggestion (`?suggestion=<id>`): once its card is on
  // the page, scroll it to the top and highlight it, a single time.
  const linkedId = useRef(searchParams.get("suggestion"))
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  useEffect(() => {
    const id = linkedId.current
    const linked = id && data?.items.find((item) => item.id === id)
    if (linked && linked.status === "open" && linked.kind !== "gap" && tab !== linked.kind) {
      setTab(linked.kind)
      return
    }
    const card = id ? document.getElementById(`suggestion-${id}`) : null
    if (!card) return
    linkedId.current = null
    card.scrollIntoView({ block: "start" })
    setHighlightedId(id)
  }, [data, tab])

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />

      <main className="app-content flex-1 p-8">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold text-foreground">Knowledge Base Suggestions</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Review missing hotel information and answers that need a closer look.
              {hotelName ? <span> · {hotelName}</span> : null}
            </p>
          </div>
          <RefreshButton onRefresh={handleRefresh} refreshing={refreshing} />
        </div>

        {hotelLoading ? (
          <Notice tone="muted" message="Loading hotel selection..." />
        ) : hotelError ? (
          <Notice tone="error" message={hotelError} />
        ) : !hotelId ? (
          <Notice
            tone="muted"
            message={
              accessState === "no-access"
                ? "Your account isn't set up for any hotels yet. Contact Resonata to have your account configured."
                : "Select a hotel to view knowledge base suggestions."
            }
          />
        ) : null}

        {hotelId ? (
          <Tabs
            value={activeSource}
            onValueChange={(value) => changeSource(value as SuggestionSource)}
            className="mb-6"
          >
            <TabsList className="h-auto flex-wrap justify-start">
              <TabsTrigger value="callers" className="px-3">
                From callers
              </TabsTrigger>
              <TabsTrigger value="website" className="px-3">
                From your website
                {website ? (
                  <span className="ml-1 text-xs text-muted-foreground">
                    {website.counts.open.toLocaleString()}
                  </span>
                ) : null}
              </TabsTrigger>
              {firstReviewVisible ? (
                <TabsTrigger value="first_review" className="px-3">
                  First website review
                  <span className="ml-1 text-xs text-muted-foreground">
                    {website.counts.first_review_open.toLocaleString()}
                  </span>
                </TabsTrigger>
              ) : null}
            </TabsList>
          </Tabs>
        ) : null}

        {hotelId && activeSource !== "callers" ? (
          <WebsiteSuggestionsPanel
            key={`${hotelId}:${activeSource}`}
            hotelId={hotelId}
            phase={activeSource === "first_review" ? "first_review" : "weekly"}
            onOnboardingClosed={() => changeSource("website")}
          />
        ) : null}

        {hotelId && activeSource === "callers" ? (
          <>
            {activity && (
              <div className="mb-5 flex flex-wrap gap-x-4 gap-y-1 rounded-lg border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">Last 24 hours</span>
                <span>{activity.calls} calls analyzed</span>
                <span>{activity.checked} questions checked</span>
                <span>{activity.pending} pending</span>
                {activity.failed > 0 && (
                  <span className="font-medium text-warning">{activity.failed} incomplete after errors</span>
                )}
              </div>
            )}
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <Tabs
                value={tab}
                onValueChange={(value) => setTab(value as SuggestionTab)}
              >
                <TabsList className="h-auto flex-wrap justify-start">
                  {STATUS_TABS.map((tab) => (
                    <TabsTrigger key={tab.value} value={tab.value} className="px-3">
                      {tab.label}
                      {counts ? (
                        <span className="ml-1 text-xs text-muted-foreground">
                          {counts[tab.value].toLocaleString()}
                        </span>
                      ) : null}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Sort by</span>
                <OptionSelect
                  aria-label="Sort suggestions"
                  value={sort}
                  onValueChange={(value) => setSort(value as SuggestionSort)}
                  options={SORT_OPTIONS}
                  className="w-40"
                />
              </div>
            </div>

            {error ? <Notice tone="error" message={describeError(error)} /> : null}
            {isLoading && !data ? (
              <div className="mb-6 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading suggestions...
              </div>
            ) : null}

            {data && items.length === 0 ? (
              <Card className="border-border">
                <CardContent className="flex items-start gap-4 p-6">
                  <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-primary/10">
                    <Lightbulb className="h-5 w-5 text-primary" />
                  </div>
                  <p className="text-sm text-muted-foreground">{EMPTY_MESSAGES[tab]}</p>
                </CardContent>
              </Card>
            ) : null}

            <div className="space-y-4">
              {items.map((suggestion) => (
                <SuggestionCard
                  key={suggestion.id}
                  hotelId={hotelId}
                  suggestion={suggestion}
                  expanded={expanded.has(suggestion.id)}
                  busy={pendingId === suggestion.id}
                  highlighted={highlightedId === suggestion.id}
                  onHighlightEnd={() => setHighlightedId(null)}
                  onToggle={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev)
                      if (next.has(suggestion.id)) next.delete(suggestion.id)
                      else next.add(suggestion.id)
                      return next
                    })
                  }
                  onChangeStatus={(next) => void changeStatus(suggestion, next)}
                />
              ))}
            </div>
          </>
        ) : null}
      </main>
    </div>
  )
}

function SuggestionCard({
  hotelId,
  suggestion,
  expanded,
  busy,
  highlighted,
  onHighlightEnd,
  onToggle,
  onChangeStatus,
}: {
  hotelId: string
  suggestion: KbSuggestion
  expanded: boolean
  busy: boolean
  highlighted: boolean
  onHighlightEnd: () => void
  onToggle: () => void
  onChangeStatus: (next: KbSuggestionStatus) => void
}) {
  const calls = suggestion.occurrence_count
  const transferred = suggestion.transferred_count
  // Open "please confirm" item: the agent said the hotel doesn't have this.
  const confirming = suggestion.kind === "confirm" && suggestion.status === "open"
  return (
    // The scroll margin clears the fixed bar at the top on phones.
    <Card
      id={`suggestion-${suggestion.id}`}
      className={`scroll-mt-20 border-border md:scroll-mt-6 ${highlighted ? "highlight-fade" : ""}`}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onHighlightEnd()
      }}
    >
      <CardContent className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-card-foreground">{suggestion.question}</h3>
          {suggestion.suggested_section_title ? (
            <Badge variant="secondary" className="bg-primary/10 text-primary">
              {suggestion.suggested_section_title}
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Asked on{" "}
          <span className="font-semibold text-card-foreground">{calls.toLocaleString()}</span>{" "}
          {calls === 1 ? "call" : "calls"} · last asked {formatDate(suggestion.last_asked_at)}
        </p>

        {transferred > 0 ? (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm font-medium text-warning">
            <PhoneForwarded className="h-4 w-4 flex-shrink-0" />
            {transferredLine(transferred, calls)}
          </div>
        ) : null}

        {(suggestion.agent_answer || suggestion.kb_evidence) && (
          <dl className="mt-4 grid gap-2 rounded-lg bg-muted/40 p-3 text-sm sm:grid-cols-[9rem_1fr]">
            {suggestion.agent_answer && (
              <>
                <dt className="text-muted-foreground">Agent said</dt>
                <dd className="break-words">“{suggestion.agent_answer}”</dd>
              </>
            )}
            {suggestion.kb_evidence && (
              <>
                <dt className="text-muted-foreground">KB evidence</dt>
                <dd className="break-words">“{suggestion.kb_evidence}”</dd>
              </>
            )}
          </dl>
        )}

        {confirming ? (
          <p className="mt-4 text-sm text-card-foreground">
            Your knowledge base doesn&apos;t mention this, so your agent told{" "}
            {calls === 1 ? "the caller" : "these callers"}{" "}
            you don&apos;t have it. Is that right?
          </p>
        ) : null}

        <dl className={`mt-4 grid gap-3 text-sm sm:grid-cols-[9rem_1fr] ${confirming ? "hidden" : ""}`}>
          <dt className="text-muted-foreground">Review reason</dt>
          <dd className="text-card-foreground">{suggestion.missing_info}</dd>
          <dt className="text-muted-foreground">Next step</dt>
          <dd className="text-card-foreground">{suggestion.guidance}</dd>
          <dt className="text-muted-foreground">Suggested section</dt>
          <dd className="text-card-foreground">
            {suggestion.suggested_section_title ?? "Wherever it fits best"}
          </dd>
        </dl>

        {suggestion.status !== "open" && suggestion.resolved_at ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {suggestion.status === "resolved"
              ? "Marked as done"
              : suggestion.status === "confirmed_absent"
                ? "Confirmed as not offered"
                : "Dismissed"}
            {suggestion.resolved_by_email ? ` by ${suggestion.resolved_by_email}` : ""} on{" "}
            {formatDate(suggestion.resolved_at)}
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <Button size="sm" disabled={busy} onClick={() => onChangeStatus("confirmed_absent")}>
                <Check />
                Correct, we don&apos;t have it
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href={knowledgeBaseHref(suggestion.suggested_section)}>
                  <BookOpenCheck />
                  We do have it
                </Link>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onChangeStatus("dismissed")}
              >
                <X />
                Dismiss
              </Button>
            </>
          ) : suggestion.status === "open" ? (
            <>
              <Button asChild size="sm">
                <Link href={knowledgeBaseHref(suggestion.suggested_section)}>
                  <BookOpenCheck />
                  {suggestion.kind === "incorrect" ? "Review knowledge base" : "Add to knowledge base"}
                </Link>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onChangeStatus("resolved")}
              >
                <Check />
                Mark as done
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onChangeStatus("dismissed")}
              >
                <X />
                Dismiss
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onChangeStatus("open")}
            >
              <RotateCcw />
              Reopen
            </Button>
          )}
          {busy ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
            {expanded ? "Hide example calls" : "Show example calls"}
          </button>
        </div>

        {expanded ? <SuggestionOccurrences hotelId={hotelId} suggestionId={suggestion.id} /> : null}
      </CardContent>
    </Card>
  )
}

function transferredLine(transferred: number, calls: number): string {
  if (calls === 1) return "This call was transferred to staff because of this question."
  return `${transferred.toLocaleString()} of these ${calls.toLocaleString()} calls ${
    transferred === 1 ? "was" : "were"
  } transferred to staff because of this question.`
}

// Lazy, paginated list of the calls behind a suggestion. Mounted only while
// its card is expanded, so nothing is fetched until the user asks.
function SuggestionOccurrences({ hotelId, suggestionId }: { hotelId: string; suggestionId: string }) {
  const [page, setPage] = useState(0)
  const { data, isLoading, error } = useSWR(
    ["kb-suggestion-occurrences", hotelId, suggestionId, page] as const,
    ([, hid, sid, p]) =>
      fetchKbSuggestionOccurrences({
        hotel_id: hid,
        suggestion_id: sid,
        limit: OCCURRENCES_PER_PAGE,
        offset: p * OCCURRENCES_PER_PAGE,
      }),
    { keepPreviousData: true },
  )

  if (error) {
    return <p className="mt-3 text-xs text-destructive">{describeError(error)}</p>
  }
  if (!data) {
    return (
      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        {isLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
        Loading calls...
      </p>
    )
  }
  if (data.total === 0) {
    return <p className="mt-3 text-xs text-muted-foreground">No calls found for this suggestion.</p>
  }

  const totalPages = Math.max(1, Math.ceil(data.total / OCCURRENCES_PER_PAGE))
  const safePage = Math.min(page, totalPages - 1)
  return (
    <div className="mt-4 space-y-2 border-l-2 border-border pl-4">
      {data.occurrences.map((occ) => {
        const transferredBecause = occ.call_transferred && occ.led_to_transfer
        return (
          <div key={occ.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
            <span
              className={
                occ.question_text ? "text-card-foreground/90" : "italic text-muted-foreground"
              }
            >
              {occ.question_text ? `“${occ.question_text}”` : "(redacted for privacy)"}
            </span>
            <span className="flex flex-shrink-0 items-center gap-3 text-xs text-muted-foreground">
              {transferredBecause ? (
                <Badge variant="outline" className="border-warning/40 bg-warning/10 text-warning">
                  <PhoneForwarded />
                  Transferred{occ.transfer_department_name ? ` to ${occ.transfer_department_name}` : ""}
                </Badge>
              ) : occ.call_transferred ? (
                <Badge variant="outline" className="text-muted-foreground">
                  Call transferred
                </Badge>
              ) : null}
              <span>{formatDateTime(occ.asked_at)}</span>
              {occ.provider_call_id ? (
                <Link
                  href={`/call-log?q=${encodeURIComponent(occ.provider_call_id)}`}
                  className="underline-offset-2 hover:text-foreground hover:underline"
                >
                  View call
                </Link>
              ) : null}
            </span>
          </div>
        )
      })}
      {data.total > OCCURRENCES_PER_PAGE ? (
        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-muted-foreground">
            {safePage * OCCURRENCES_PER_PAGE + 1}–
            {Math.min((safePage + 1) * OCCURRENCES_PER_PAGE, data.total)} of {data.total}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              aria-label="Previous calls"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-1 text-xs text-muted-foreground">
              {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={safePage >= totalPages - 1}
              aria-label="Next calls"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Notice({ tone, message }: { tone: "muted" | "error"; message: string }) {
  const classes =
    tone === "error"
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : "border-border bg-muted/40 text-muted-foreground"
  return (
    <div className={`mb-4 flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${classes}`}>
      {tone === "error" ? <AlertTriangle className="mt-0.5 h-4 w-4" /> : null}
      <span>{message}</span>
    </div>
  )
}

function formatDate(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
}

function formatDateTime(iso: string): string {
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

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = (error.body as { detail?: unknown } | undefined)?.detail
    if (typeof detail === "string") return detail
    return error.message
  }
  return error instanceof Error ? error.message : String(error)
}

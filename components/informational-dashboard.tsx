"use client"

import { useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import useSWR from "swr"
import { AlertTriangle, ArrowUpRight, ChevronRight, PencilLine } from "lucide-react"

import { DateRangeFilter } from "@/components/date-range-filter"
import { RefreshButton } from "@/components/refresh-button"
import { Sidebar } from "@/components/sidebar"
import { Card, CardContent } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { ApiError, type InformationalSummary, fetchInformationalSummary } from "@/lib/api"
import { type DateRange, dateRangeError, rangeForLastDays, rangeForTimespan } from "@/lib/date-range"
import { useHotel } from "@/lib/hotel-context"
import {
  INFORMATIONAL_OUTCOMES,
  informationalCallsHref,
  sharePercent,
  topReasons,
} from "@/lib/informational-calls"
import { KB_SUGGESTIONS_ROUTE, knowledgeBaseHref } from "@/lib/kb-suggestions"
import { useDebouncedValue } from "@/hooks/use-debounced-value"

const DEFAULT_DAYS = 7
const FETCH_DEBOUNCE_MS = 400

// The home page of a hotel whose agent answers questions and transfers, and
// never books. All numbers come from calls that agent answered, and each one
// opens the calls it counts.
export function InformationalDashboard() {
  const { hotelId, hotelTimezone } = useHotel()

  const [timespan, setTimespan] = useState(String(DEFAULT_DAYS))
  const [custom, setCustom] = useState<DateRange>(() => rangeForLastDays(DEFAULT_DAYS))
  const customStart = useDebouncedValue(custom.start, FETCH_DEBOUNCE_MS)
  const customEnd = useDebouncedValue(custom.end, FETCH_DEBOUNCE_MS)
  const range = useMemo<DateRange>(
    () =>
      timespan === "custom"
        ? { start: customStart, end: customEnd }
        : rangeForTimespan(timespan, hotelTimezone),
    [timespan, customStart, customEnd, hotelTimezone],
  )
  const isCustom = timespan === "custom"
  const rangeInvalid = isCustom && dateRangeError(range.start, range.end) !== null

  const { data, error, mutate } = useSWR(
    hotelId && !rangeInvalid
      ? (["informational-summary", hotelId, range.start, range.end] as const)
      : null,
    ([, hotel_id, start_date, end_date]) =>
      fetchInformationalSummary({ hotel_id, start_date, end_date }),
    { keepPreviousData: false },
  )

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await mutate()
    } catch {
      // The failure shows through `error`.
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="min-h-screen bg-background flex">
      <Sidebar />
      <main className="app-content flex-1 p-8">
        <div className="dashboard-intro flex flex-wrap items-start justify-between gap-4 mb-8">
          <div>
            <p className="app-eyebrow mb-3">Performance overview</p>
            <h1 className="text-2xl font-semibold text-foreground">Your hotel, at a glance.</h1>
            <div className="mt-1">
              <DateRangeFilter
                variant="header"
                timespan={timespan}
                range={range}
                customStart={custom.start}
                customEnd={custom.end}
                rangeError={isCustom ? dateRangeError(custom.start, custom.end) : null}
                onSelectTimespan={(value) => {
                  // Seed the custom inputs from the window already on screen.
                  if (value === "custom" && !isCustom) setCustom(range)
                  setTimespan(value)
                }}
                onCustomStart={(start) => setCustom((prev) => ({ ...prev, start }))}
                onCustomEnd={(end) => setCustom((prev) => ({ ...prev, end }))}
              />
            </div>
          </div>
          <RefreshButton onRefresh={handleRefresh} refreshing={refreshing} />
        </div>

        {error ? (
          <div className="mb-6 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4" />
            <span>{describeError(error)}</span>
          </div>
        ) : null}

        <TotalsRow data={data} range={range} />
        <div className="dashboard-grid grid grid-cols-1 xl:grid-cols-2 gap-5">
          <OutcomesCard data={data} range={range} />
          <ReasonsCard data={data} range={range} />
          <DepartmentsCard data={data} range={range} />
          <NeedsInputCard data={data} />
        </div>
      </main>
    </div>
  )
}

type CardProps = { data: InformationalSummary | undefined; range: DateRange }

// The period's three totals, in one row above the cards.
function TotalsRow({ data, range }: CardProps) {
  const answers = data?.questions_answered
  const allCalls = data?.total_calls ? informationalCallsHref({ range }) : undefined
  return (
    <Card className="metric-card mb-5 overflow-hidden rounded-[1.25rem] border-border py-0">
      <CardContent className="grid grid-cols-1 divide-y divide-border p-0 md:grid-cols-3 md:divide-x md:divide-y-0">
        <Total
          label="Calls"
          value={data?.total_calls.toLocaleString()}
          detail="Taken by your agent"
          href={allCalls}
        />
        <Total
          label="Questions answered"
          value={answers?.questions.toLocaleString()}
          detail={answers ? `In ${plural(answers.calls, "call")}` : undefined}
          href={
            answers?.questions
              ? informationalCallsHref({ range, outcome: "questions_answered" })
              : undefined
          }
        />
        <Total
          label="Total call time"
          value={data && formatDuration(data.total_call_seconds)}
          detail="Across all calls"
          href={allCalls}
        />
      </CardContent>
    </Card>
  )
}

function Total({
  label,
  value = "--",
  detail,
  href,
}: {
  label: string
  value?: string
  detail?: string
  href?: string // omitted when there is nothing to open
}) {
  const body = (
    <>
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
      <p className="metric-value mt-2 text-3xl font-semibold leading-tight text-card-foreground group-hover:text-primary">
        {value}
      </p>
      <p className="mt-1 min-h-4 text-xs text-muted-foreground">{detail}</p>
    </>
  )
  if (!href) return <div className="px-5 py-5 md:px-7 md:py-6">{body}</div>
  return (
    <Link href={href} className="group block px-5 py-5 md:px-7 md:py-6 hover:bg-muted/40">
      {body}
    </Link>
  )
}

function OutcomesCard({ data, range }: CardProps) {
  const answeredFirst = data?.questions_answered.before_transfer ?? 0
  return (
    <DashboardCard title="How calls ended" subtitle="Each call is counted once">
      <div className="-mx-2 space-y-1">
        {INFORMATIONAL_OUTCOMES.map((outcome) => {
          const count = data?.outcomes[outcome.value]
          return (
            <CountRow
              key={outcome.value}
              label={outcome.label}
              hint={
                outcome.value === "sent_to_staff" && answeredFirst > 0
                  ? `${outcome.hint}, after answering ${plural(answeredFirst, "question")} in total`
                  : outcome.hint
              }
              count={count}
              max={data?.total_calls ?? 0}
              share={data ? sharePercent(count ?? 0, data.total_calls) : null}
              href={informationalCallsHref({ range, outcome: outcome.value })}
            />
          )
        })}
      </div>
    </DashboardCard>
  )
}

function ReasonsCard({ data, range }: CardProps) {
  const [transferredOnly, setTransferredOnly] = useState(false)
  const reasons = topReasons(data?.reasons ?? [], transferredOnly)
  const interest = data?.booking_interest
  const interestCalls = transferredOnly ? interest?.transferred_calls : interest?.calls
  return (
    <DashboardCard
      title="Why people called"
      subtitle="Top five reasons. A call can have more than one."
      action={
        <div className="flex items-center gap-2">
          <Switch
            id="transferred-only"
            checked={transferredOnly}
            onCheckedChange={setTransferredOnly}
          />
          <Label htmlFor="transferred-only" className="text-xs font-medium text-muted-foreground">
            Transferred calls only
          </Label>
        </div>
      }
    >
      {reasons.length > 0 ? (
        <div className="-mx-2 space-y-1">
          {reasons.map(({ reason, count }) => (
            <CountRow
              key={reason}
              label={reason}
              count={count}
              max={reasons[0].count}
              href={informationalCallsHref({
                range,
                reasons: [reason],
                transferred: transferredOnly,
              })}
            />
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {!data
            ? "Loading..."
            : transferredOnly
              ? "No transferred calls with a reason in this period."
              : "No call reasons in this period."}
        </p>
      )}
      {interest && interestCalls ? (
        <Link
          href={informationalCallsHref({
            range,
            reasons: interest.reasons,
            transferred: transferredOnly,
          })}
          className="group mt-4 flex items-center justify-between gap-3 border-t border-border pt-4 text-sm text-muted-foreground hover:text-foreground"
        >
          <span>
            <span className="font-semibold text-card-foreground tabular-nums group-hover:text-primary">
              {plural(interestCalls, transferredOnly ? "transferred call" : "call")}
            </span>{" "}
            about booking, rates or events
          </span>
          <ChevronRight className="size-4 shrink-0" />
        </Link>
      ) : null}
    </DashboardCard>
  )
}

// Adds up to "Sent to staff" in the outcomes card.
function DepartmentsCard({ data, range }: CardProps) {
  const departments = data?.departments ?? []
  const sent = data?.outcomes.sent_to_staff ?? 0
  return (
    <DashboardCard title="Where calls went" subtitle="Calls sent to staff, by department">
      {departments.length > 0 ? (
        <div className="-mx-2 space-y-1">
          {departments.map(({ department, calls }) => (
            <CountRow
              key={department ?? ""}
              label={department ?? "Other number"}
              count={calls}
              max={departments[0].calls}
              share={sharePercent(calls, sent)}
              href={department ? informationalCallsHref({ range, department }) : undefined}
            />
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {data ? "No transfer departments set up yet." : "Loading..."}
        </p>
      )}
    </DashboardCard>
  )
}

function NeedsInputCard({ data }: { data: InformationalSummary | undefined }) {
  const needs = data?.needs_input
  return (
    <DashboardCard
      title="Needs your input"
      subtitle="Questions your agent couldn't answer"
      action={
        <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
          All time
        </span>
      }
    >
      {needs && needs.items.length > 0 ? (
        <ul className="divide-y divide-border">
          {needs.items.map((item) => (
            <li key={item.id} className="flex items-start justify-between gap-4 py-3 first:pt-0">
              <div className="min-w-0">
                <p className="text-sm font-medium text-card-foreground">{item.question}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {item.transferred_calls > 0 && (
                    <>
                      <Link
                        href={informationalCallsHref({
                          kbSuggestionId: item.id,
                          kbLedToTransfer: true,
                        })}
                        className="underline-offset-2 hover:text-foreground hover:underline"
                      >
                        {plural(item.transferred_calls, "transfer")}
                      </Link>
                      {" · "}
                    </>
                  )}
                  <Link
                    href={informationalCallsHref({ kbSuggestionId: item.id })}
                    className="underline-offset-2 hover:text-foreground hover:underline"
                  >
                    {plural(item.calls, "call")}
                  </Link>
                </p>
              </div>
              <Link
                href={knowledgeBaseHref(item.suggested_section)}
                aria-label={`Edit the knowledge base: ${item.question}`}
                title={item.suggested_section_title ?? undefined}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-card-foreground hover:border-primary/35 hover:text-primary"
              >
                <PencilLine className="size-3.5" /> Edit
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {needs ? "No open questions right now." : "Loading..."}
        </p>
      )}
      {needs && (needs.open_count > 0 || needs.confirm_count > 0) ? (
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-4 text-sm font-medium text-primary">
          {needs.open_count > 0 && (
            <Link
              href={KB_SUGGESTIONS_ROUTE}
              className="inline-flex items-center gap-1 hover:underline"
            >
              View all {needs.open_count.toLocaleString()} open <ArrowUpRight className="size-3.5" />
            </Link>
          )}
          {needs.confirm_count > 0 && (
            <Link
              href={`${KB_SUGGESTIONS_ROUTE}?tab=confirm`}
              className="inline-flex items-center gap-1 hover:underline"
            >
              Please confirm {needs.confirm_count.toLocaleString()}{" "}
              {needs.confirm_count === 1 ? "answer" : "answers"} <ArrowUpRight className="size-3.5" />
            </Link>
          )}
        </div>
      ) : null}
    </DashboardCard>
  )
}

function DashboardCard({
  title,
  subtitle,
  action,
  children,
}: {
  title: string
  subtitle: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <Card className="metric-card border-border h-full py-0">
      <CardContent className="p-6">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-card-foreground">{title}</h3>
            <p className="text-xs text-muted-foreground">{subtitle}</p>
          </div>
          {action}
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

// One labelled bar; the whole row opens the calls it counts.
function CountRow({
  label,
  hint,
  count,
  max,
  share,
  href,
}: {
  label: string
  hint?: string
  count: number | undefined
  max: number
  share?: string | null
  href?: string // omitted when no filter lists these calls
}) {
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-card-foreground">{label}</span>
        <span className="text-sm tabular-nums text-muted-foreground">
          {share ? <span className="mr-2 text-xs">{share}</span> : null}
          <span className="font-semibold text-card-foreground group-hover:text-primary">
            {count === undefined ? "--" : count.toLocaleString()}
          </span>
        </span>
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <div className="mt-1.5 h-1.5 rounded-full bg-muted">
        <div
          className="h-1.5 rounded-full bg-primary"
          style={{ width: `${max > 0 ? ((count ?? 0) / max) * 100 : 0}%` }}
        />
      </div>
    </>
  )
  // Nothing to open behind a zero.
  if (!count || !href) return <div className="px-2 py-1.5">{body}</div>
  return (
    <Link href={href} className="group block rounded-lg px-2 py-1.5 hover:bg-muted/50">
      {body}
    </Link>
  )
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`
}

function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60).toLocaleString()} hr ${minutes % 60} min`
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = (error.body as { detail?: unknown } | undefined)?.detail
    if (typeof detail === "string") return detail
  }
  return error instanceof Error ? error.message : String(error)
}

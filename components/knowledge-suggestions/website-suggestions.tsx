"use client"

// KB Suggestions → "From your website" (weekly cards, every editor) and
// "First website review" (platform admins while the hotel is onboarding).
// A card shows what the agent says today, the proposed answer and the exact
// website quotes. Only a person accepts; nothing changes on its own.

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import useSWR, { useSWRConfig } from "swr"
import { toast } from "sonner"
import {
  AlertTriangle,
  BookOpenCheck,
  Check,
  ExternalLink,
  Globe2,
  Loader2,
  Pencil,
  PhoneForwarded,
  RotateCcw,
  ScanSearch,
  Search,
  Send,
  X,
} from "lucide-react"

import { RunLine, errorMessage } from "@/components/website-checks-card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { apiConflict } from "@/lib/api"
import { useCurrentUser } from "@/lib/current-user-context"
import { kbSuggestionCountsKey } from "@/lib/kb-suggestions"
import {
  SHARED_LINES_NOTICE,
  acceptWebsiteSuggestion,
  closeWebsiteOnboarding,
  decisionLabel,
  dismissWebsiteSuggestion,
  fetchWebsiteHandoffSummary,
  fetchWebsiteSuggestions,
  formatDay,
  handOffWebsiteSuggestion,
  requestWebsiteScan,
  restoreWebsiteSuggestion,
  websiteChecksKey,
  websiteSuggestionsKey,
  type WebsiteEvidence,
  type WebsiteSuggestion,
  type WebsiteSuggestionList,
  type WebsiteSuggestionPhase,
  type WebsiteSuggestionStatus,
} from "@/lib/website-checks"

const STATUS_FILTERS: { value: WebsiteSuggestionStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "accepted", label: "Accepted" },
  { value: "dismissed", label: "Dismissed" },
  { value: "closed", label: "Closed" },
]

const EMPTY: Record<WebsiteSuggestionStatus, string> = {
  open: "Nothing to review. When the hotel website and the knowledge base disagree, it shows up here.",
  accepted: "No website changes accepted yet.",
  dismissed: "No dismissed website findings.",
  closed: "No closed website findings. Findings close when the website changes again or a newer one replaces them.",
}

const WEB_URL = /^https?:\/\//i

function plural(n: number, one: string, many: string) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

// Weekly open list, also read by the page for its tab counts and onboarding state.
export function useWebsiteOverview(hotelId: string | null) {
  return useSWR(
    hotelId ? websiteSuggestionsKey({ hotel_id: hotelId, phase: "weekly", status: "open" }) : null,
    ([, hid]) => fetchWebsiteSuggestions({ hotel_id: hid, phase: "weekly", status: "open" }),
    { refreshInterval: 60000 },
  )
}

export function WebsiteSuggestionsPanel({
  hotelId,
  phase,
  onOnboardingClosed,
}: {
  hotelId: string
  phase: WebsiteSuggestionPhase
  onOnboardingClosed?: () => void
}) {
  const { mutate: globalMutate } = useSWRConfig()
  const [status, setStatus] = useState<WebsiteSuggestionStatus>("open")
  const [query, setQuery] = useState("")
  const [q, setQ] = useState("")
  const [pendingId, setPendingId] = useState<string | null>(null)
  // Per-card notes from the last failed action (e.g. "run a new check first").
  // Version changes reset confirmations, but an unsaved answer belongs to the finding.
  const [drafts, setDrafts] = useState<Record<string, { text: string; version: number; title: string }>>({})
  const draftKey = (id: string) => `${hotelId}:${phase}:${id}`
  const updateDraft = (card: WebsiteSuggestion, text: string | null) =>
    setDrafts((prev) => {
      const next = { ...prev }
      const key = draftKey(card.id)
      if (text === null) delete next[key]
      else next[key] = { text, version: prev[key]?.version ?? card.version, title: card.field_label ?? "Knowledge base" }
      return next
    })
  const [notes, setNotes] = useState<Record<string, string>>({})

  useEffect(() => {
    const timer = setTimeout(() => setQ(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  const params = { hotel_id: hotelId, phase, status, q: q || undefined }
  const { data, error, isLoading, mutate } = useSWR(
    websiteSuggestionsKey(params),
    () => fetchWebsiteSuggestions(params),
    { refreshInterval: 60000, keepPreviousData: true },
  )

  const refreshAll = () => {
    void globalMutate((key) => Array.isArray(key) && key[0] === "website-suggestions" && key[1] === hotelId)
    void globalMutate(kbSuggestionCountsKey(hotelId))
    void globalMutate(websiteChecksKey(hotelId))
    if (phase === "first_review") void globalMutate(["website-handoff", hotelId])
  }

  // Put the server's version of a card into the list (or drop it when it no
  // longer belongs to this filter / phase).
  const placeCard = async (card: WebsiteSuggestion) => {
    await mutate(
      (current) =>
        current && {
          ...current,
          items:
            card.status === status && card.phase === phase
              ? current.items.map((c) => (c.id === card.id ? card : c))
              : current.items.filter((c) => c.id !== card.id),
        },
      { revalidate: false },
    )
  }

  const setNote = (id: string, note: string | null) =>
    setNotes((prev) => {
      const next = { ...prev }
      if (note) next[id] = note
      else delete next[id]
      return next
    })

  const scanNow = async () => {
    try {
      const result = await requestWebsiteScan(hotelId)
      toast.success(result.already_queued ? "A check is already queued." : "Check queued. This list updates when it finishes.")
      void globalMutate(websiteChecksKey(hotelId))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const run = async (
    card: WebsiteSuggestion,
    act: () => Promise<{ card: WebsiteSuggestion }>,
    success: string,
  ) => {
    setPendingId(card.id)
    setNote(card.id, null)
    try {
      const result = await act()
      updateDraft(card, null)
      await placeCard(result.card)
      toast.success(success)
      refreshAll()
    } catch (e) {
      const conflict = apiConflict(e)
      switch (conflict?.code) {
        case "card_changed": {
          const fresh = conflict.card as WebsiteSuggestion | undefined
          if (fresh) await placeCard(fresh)
          else void mutate()
          toast.error("This finding changed since you opened it. Review the new version before deciding.")
          break
        }
        case "refresh_required":
          await placeCard({ ...card, refresh_required: true })
          setNote(card.id, conflict.message || "The last check is too old. Run a new check before accepting.")
          break
        case "kb_changed":
          setNote(
            card.id,
            conflict.message ||
              "The knowledge base changed since this finding was made. The list is reloaded; review it again.",
          )
          void mutate()
          break
        default:
          setNote(card.id, errorMessage(e))
      }
    } finally {
      setPendingId(null)
    }
  }

  const items = useMemo(() => data?.items ?? [], [data])
  const groups = useMemo(() => {
    if (phase !== "first_review") return null
    const map = new Map<string, WebsiteSuggestion[]>()
    for (const card of items) {
      const title = card.section_title ?? "Other"
      map.set(title, [...(map.get(title) ?? []), card])
    }
    return [...map.entries()]
  }, [items, phase])

  const renderCard = (card: WebsiteSuggestion) => (
    <WebsiteSuggestionCard
      key={`${card.id}:${card.version}`}
      card={card}
      draft={drafts[draftKey(card.id)]}
      onDraft={(text) => updateDraft(card, text)}
      list={data}
      busy={pendingId === card.id}
      note={notes[card.id] ?? null}
      firstReview={phase === "first_review"}
      onScanNow={() => void scanNow()}
      onAccept={(body, wasEdited) =>
        void run(
          card,
          () => acceptWebsiteSuggestion(hotelId, card.id, { version: card.version, ...body }),
          wasEdited ? "Your answer is saved. New calls use it." : "Accepted. New calls use this answer.",
        )
      }
      onDismiss={() =>
        void run(card, () => dismissWebsiteSuggestion(hotelId, card.id, card.version), "Dismissed. You can restore it from Dismissed.")
      }
      onRestore={() =>
        void run(card, () => restoreWebsiteSuggestion(hotelId, card.id, card.version), "Restored to Open.")
      }
      onHandOff={() =>
        void run(card, () => handOffWebsiteSuggestion(hotelId, card.id, card.version), "Handed to the hotel. It is now in their weekly list.")
      }
    />
  )

  return (
    <div className="space-y-5">
      {data && <StatusStrip list={data} phase={phase} />}

      {phase === "first_review" && (
        <HandoffPanel
          hotelId={hotelId}
          onClosed={() => {
            refreshAll()
            onOnboardingClosed?.()
          }}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={status} onValueChange={(v) => setStatus(v as WebsiteSuggestionStatus)}>
          <TabsList className="h-auto flex-wrap justify-start">
            {STATUS_FILTERS.map((f) => (
              <TabsTrigger key={f.value} value={f.value} className="px-3">
                {f.label}
                {f.value === "open" && data ? (
                  <span className="ml-1 text-xs text-muted-foreground">
                    {(phase === "first_review" ? data.counts.first_review_open : data.counts.open).toLocaleString()}
                  </span>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search website findings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search answers and quotes"
            className="px-8"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")}
              className="absolute inset-y-0 right-0 px-2 text-muted-foreground hover:text-foreground">
              <X className="size-4" />
            </button>
          )}
        </div>
      </div>

      {Object.entries(drafts).map(([key, draft]) =>
        key.startsWith(draftKey("")) && !items.some((item) => draftKey(item.id) === key && item.status === "open") ? (
          <div key={key} className="space-y-2 rounded-md border p-3 text-sm">
            <p>Unsaved answer for {draft.title}. This finding is no longer in the open list shown here.</p>
            <Textarea readOnly value={draft.text} aria-label="Unsaved answer" />
            <Button variant="outline" size="sm" onClick={() => setDrafts((prev) => {
              const next = { ...prev }
              delete next[key]
              return next
            })}>Discard draft</Button>
          </div>
        ) : null,
      )}

      {error && !data ? (
        <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4" />
          <span>{errorMessage(error)}</span>
        </div>
      ) : null}
      {isLoading && !data ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading website findings...
        </div>
      ) : null}

      {data && items.length === 0 ? (
        <Card className="border-border">
          <CardContent className="flex items-start gap-4 p-6">
            <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-primary/10">
              <Globe2 className="h-5 w-5 text-primary" />
            </div>
            <p className="text-sm text-muted-foreground">
              {q ? "No findings match this search." : EMPTY[status]}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {groups ? (
        <div className="space-y-6">
          {groups.map(([title, cards]) => (
            <section key={title} className="space-y-3">
              <h3 className="text-sm font-semibold text-foreground">
                {title} <span className="font-normal text-muted-foreground">({cards.length})</span>
              </h3>
              {cards.map(renderCard)}
            </section>
          ))}
        </div>
      ) : (
        <div className="space-y-4">{items.map(renderCard)}</div>
      )}
    </div>
  )
}

function StatusStrip({ list, phase }: { list: WebsiteSuggestionList; phase: WebsiteSuggestionPhase }) {
  const run = list.last_run
  return (
    <div className="space-y-2">
      {!list.enabled && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          Website checks are off for this hotel. Resonata can turn them on in{" "}
          <Link href="/settings" className="text-primary hover:underline">
            Settings
          </Link>
          .
        </div>
      )}
      {list.paused && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
          Website checks are paused right now. Accepting changes is turned off until they resume.
        </div>
      )}
      {list.shared_lines && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {SHARED_LINES_NOTICE}
        </div>
      )}
      <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border bg-muted/30 px-4 py-3">
        <p className="text-sm">
          <span className="text-muted-foreground">Last successful check: </span>
          <span className="font-medium">
            {list.last_successful_check_at ? formatDay(list.last_successful_check_at) : "None yet"}
          </span>
        </p>
        {run && run.status !== "succeeded" ? <RunLine run={run} label="Latest check" /> : null}
        {phase === "first_review" && (
          <p className="text-sm text-muted-foreground">
            Only Resonata sees this list. These findings are not in the hotel&apos;s count.
          </p>
        )}
      </div>
    </div>
  )
}

function WebsiteSuggestionCard({
  card,
  draft,
  onDraft,
  list,
  busy,
  note,
  firstReview,
  onScanNow,
  onAccept,
  onDismiss,
  onRestore,
  onHandOff,
}: {
  card: WebsiteSuggestion
  draft?: { text: string; version: number }
  onDraft: (value: string | null) => void
  list: WebsiteSuggestionList | undefined
  busy: boolean
  note: string | null
  firstReview: boolean
  onScanNow: () => void
  onAccept: (
    body: { value?: string; resolve_question_ids?: string[]; reconcile_confirmed_absent_ids?: string[] },
    edited: boolean,
  ) => void
  onDismiss: () => void
  onRestore: () => void
  onHandOff: () => void
}) {
  const editing = draft !== undefined
  const editValue = draft?.text ?? card.proposed_value ?? card.current_value ?? ""
  const [reconciled, setReconciled] = useState<Set<string>>(new Set())
  const [resolved, setResolved] = useState<Set<string>>(new Set())

  const open = card.status === "open"
  const needsConfirmation = card.kind === "needs_confirmation"
  const paused = Boolean(list?.paused)
  const { isPlatformAdmin } = useCurrentUser()
  const blocked = !open || paused || card.suspended || card.refresh_required
  const allReconciled = card.confirmed_absent.every((item) => reconciled.has(item.id))
  const canAccept = card.accept_allowed && !needsConfirmation && !blocked && allReconciled
  const canEdit = card.edit_allowed && !blocked && allReconciled
  const fieldTitle = [card.section_title, card.field_label].filter(Boolean).join(" → ") || "Knowledge base"

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set)
    if (on) next.add(id)
    else next.delete(id)
    return next
  }

  const acceptBody = (value?: string) => ({
    ...(value !== undefined ? { value } : {}),
    resolve_question_ids: [...resolved],
    reconcile_confirmed_absent_ids: [...reconciled],
  })

  return (
    <Card className="min-w-0 border-border py-0">
      <CardContent className="space-y-4 p-4 [overflow-wrap:anywhere] sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            {needsConfirmation && (
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                Needs confirmation
              </p>
            )}
            <h3 className="text-base font-semibold text-card-foreground">{fieldTitle}</h3>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {card.suspended && <Badge variant="outline">Waiting for a recheck</Badge>}
            {card.refresh_required && <Badge variant="outline">Needs a new check</Badge>}
            {card.kind === "editor" && <Badge variant="secondary">Edit in the editor</Badge>}
          </div>
        </div>

        <dl className={`grid gap-2 text-sm ${card.proposed_value !== null && open ? "sm:grid-cols-2" : ""}`}>
          <div className="min-w-0 rounded-xl bg-muted/60 p-3">
            <dt className="mb-1 text-xs font-medium text-muted-foreground">Current answer</dt>
            <dd className="whitespace-pre-wrap leading-relaxed">
              {card.current_value ?? "Not in the knowledge base"}
            </dd>
          </div>
          {card.proposed_value !== null && (
            <div className="min-w-0 rounded-xl border border-primary/20 bg-primary/5 p-3">
              <dt className="mb-1 text-xs font-medium text-primary">Proposed answer</dt>
              <dd className="whitespace-pre-wrap leading-relaxed">{card.proposed_value}</dd>
            </div>
          )}
          {card.applied_value !== null && !open && (
            <div className="rounded-xl border p-3">
              <dt className="mb-1 text-xs font-medium text-muted-foreground">Saved answer</dt>
              <dd className="whitespace-pre-wrap">{card.applied_value}</dd>
            </div>
          )}
        </dl>

        {card.evidence.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Website evidence</p>
            {card.evidence.map((ev, i) => (
              <EvidenceRow key={`${ev.url}-${i}`} evidence={ev} showValue={needsConfirmation} />
            ))}
          </div>
        )}

        {card.caller_interest && card.caller_interest.calls > 0 && (
          <div className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm font-medium text-warning">
            <PhoneForwarded className="h-4 w-4 flex-shrink-0" />
            {plural(card.caller_interest.calls, "call", "calls")} asked about this.
            {card.caller_interest.transfers > 0
              ? ` ${card.caller_interest.transfers.toLocaleString()} transferred for this reason.`
              : ""}
          </div>
        )}

        {card.reason && <p className="text-sm text-card-foreground">{card.reason}</p>}

        {open && card.confirmed_absent.length > 0 && (
          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            {card.confirmed_absent.map((item) => (
              <label key={item.id} className="flex items-start gap-2">
                <Checkbox
                  className="mt-0.5"
                  checked={reconciled.has(item.id)}
                  onCheckedChange={(v) => setReconciled((s) => toggle(s, item.id, v === true))}
                  disabled={busy}
                />
                <span>
                  Your team previously confirmed this is not offered: “{item.question}”. Tick to confirm
                  it is offered now.
                </span>
              </label>
            ))}
          </div>
        )}

        {open && card.caller_interest && card.caller_interest.questions.length > 0 && (
          <div className="space-y-1.5 text-sm">
            <p className="text-muted-foreground">This answer resolves these caller questions:</p>
            {card.caller_interest.questions.map((question) => (
              <label key={question.id} className="flex items-start gap-2">
                <Checkbox
                  className="mt-0.5"
                  checked={resolved.has(question.id)}
                  onCheckedChange={(v) => setResolved((s) => toggle(s, question.id, v === true))}
                  disabled={busy}
                />
                <span>“{question.question}”</span>
              </label>
            ))}
          </div>
        )}

        {open && (
          <BlockedReasons
            card={card}
            paused={paused}
            needsConfirmation={needsConfirmation}
            allReconciled={allReconciled}
            onScanNow={onScanNow}
            scanAvailable={Boolean(isPlatformAdmin && list?.enabled && !paused)}
          />
        )}
        {note && (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {note}
          </p>
        )}

        {editing && open && (
          <div className="space-y-2">
            <label className="block space-y-2 text-sm font-medium">
              {draft.version !== card.version && (
                <span className="block text-amber-700">This finding changed. Review the latest evidence before saving your answer.</span>
              )}
              Your answer
              <Textarea
                autoFocus
                className="mt-2"
                value={editValue}
                onChange={(e) => onDraft(e.target.value)}
                disabled={busy}
                rows={3}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy || !canEdit || !editValue.trim()}
                onClick={() => onAccept(acceptBody(editValue.trim()), true)}
              >
                <Check />
                Save and accept
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDraft(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {!open && <DecisionLine card={card} />}

        <div className="flex flex-wrap items-center gap-2 border-t pt-3 empty:hidden">
          {open && !editing ? (
            <>
              {card.kind === "editor" && card.editor_link?.startsWith("/") && (
                <Button asChild size="sm">
                  <Link href={card.editor_link}>
                    <BookOpenCheck />
                    Open in editor
                  </Link>
                </Button>
              )}
              {(card.kind !== "editor" || card.accept_allowed) && (
                <Button
                  size="sm"
                  variant={card.kind === "editor" ? "outline" : "default"}
                  disabled={busy || !canAccept}
                  onClick={() => onAccept(acceptBody(), false)}
                >
                  <Check />
                  Accept
                </Button>
              )}
              {card.edit_allowed && (
                <Button size="sm" variant="outline" disabled={busy || !canEdit} onClick={() => onDraft(editValue)}>
                  <Pencil />
                  Edit answer
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>
                <X />
                Dismiss
              </Button>
              {firstReview && (
                <Button size="sm" variant="outline" disabled={busy} onClick={onHandOff}>
                  <Send />
                  Hand to hotel
                </Button>
              )}
            </>
          ) : card.status === "dismissed" ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={onRestore}>
              <RotateCcw />
              Restore
            </Button>
          ) : null}
          {busy ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
        </div>
      </CardContent>
    </Card>
  )
}

function EvidenceRow({ evidence, showValue }: { evidence: WebsiteEvidence; showValue: boolean }) {
  const linkable = WEB_URL.test(evidence.url)
  return (
    <div className={`border-l-2 px-3 py-1 text-sm ${evidence.agrees ? "border-border" : "border-amber-300 dark:border-amber-900"}`}>
      {!evidence.agrees && (
        <Badge variant="outline" className="mb-1 border-amber-300 text-amber-700 dark:text-amber-400">
          Conflicting source
        </Badge>
      )}
      {/* Plain text only: website content is never rendered as HTML. */}
      <p className="whitespace-pre-wrap break-words">“{evidence.quote}”</p>
      {showValue && evidence.value ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Says: <span className="text-foreground">{evidence.value}</span>
        </p>
      ) : null}
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span className="break-all">{evidence.title || evidence.url}</span>
        {evidence.checked_at ? <span>· checked {formatDay(evidence.checked_at)}</span> : null}
        {linkable ? (
          <a
            href={evidence.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            · View page
            <ExternalLink className="h-3 w-3" />
          </a>
        ) : null}
      </p>
    </div>
  )
}

function BlockedReasons({
  card,
  paused,
  needsConfirmation,
  allReconciled,
  onScanNow,
  scanAvailable,
}: {
  card: WebsiteSuggestion
  paused: boolean
  needsConfirmation: boolean
  allReconciled: boolean
  onScanNow: () => void
  scanAvailable: boolean
}) {
  const lines: string[] = []
  if (paused) lines.push("Website checks are paused, so accepting is turned off.")
  if (card.suspended) lines.push("The website evidence could not be read on the last check. This waits for the next check.")
  if (needsConfirmation)
    lines.push("The website says different things. Confirm the right answer with the hotel, then choose Edit answer or Dismiss.")
  else if (!card.accept_allowed && card.accept_blocked_reason) lines.push(card.accept_blocked_reason)
  if (!allReconciled) lines.push("Tick each item above before accepting.")
  if (lines.length === 0 && !card.refresh_required) return null
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {card.refresh_required && (
        <div className="flex flex-wrap items-center gap-2">
          <p>
            The last check of this page is too old to accept from.{" "}
            {scanAvailable ? "Run a new check first." : "It is checked again at the next weekly check."}
          </p>
          {scanAvailable && (
            <Button size="sm" variant="outline" onClick={onScanNow}>
              <ScanSearch />
              Scan now
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function DecisionLine({ card }: { card: WebsiteSuggestion }) {
  const by = card.decided_by ? ` by ${card.decided_by}` : ""
  const on = card.decided_at ? ` on ${formatDay(card.decided_at)}` : ""
  const label = decisionLabel(card)
  return (
    <p className="text-xs text-muted-foreground">
      {label}
      {card.status === "accepted" || card.status === "dismissed" ? by : ""}
      {on}.
    </p>
  )
}

function HandoffPanel({ hotelId, onClosed }: { hotelId: string; onClosed: () => void }) {
  const { data, error, mutate } = useSWR(["website-handoff", hotelId] as const, ([, hid]) =>
    fetchWebsiteHandoffSummary(hid),
  )
  const [closing, setClosing] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const close = async () => {
    setClosing(true)
    setProblem(null)
    try {
      await closeWebsiteOnboarding(hotelId)
      toast.success("Onboarding closed. The hotel now reviews website findings weekly.")
      onClosed()
    } catch (e) {
      if (apiConflict(e)?.code === "unowned_items") {
        setProblem(
          "Every finding needs an owner before onboarding can close. Accept, dismiss or hand each open card to the hotel.",
        )
        void mutate()
      } else {
        setProblem(errorMessage(e))
      }
    } finally {
      setClosing(false)
    }
  }

  return (
    <Card className="border-border">
      <CardContent className="space-y-3 p-5">
        <h3 className="text-base font-semibold">Handoff summary</h3>
        {error && !data ? <p className="text-sm text-destructive">{errorMessage(error)}</p> : null}
        {!data && !error ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading summary...
          </p>
        ) : null}
        {data && (
          <>
            <p className="text-sm">{data.text}</p>
            <p className="text-xs text-muted-foreground">
              {data.pages_checked} of {data.pages_selected} pages checked · {plural(data.differences_found, "difference", "differences")} ·{" "}
              {data.decided} decided · {data.handed_to_hotel} handed to the hotel · {data.open} still open
            </p>
            {data.pages_needing_manual_check.length > 0 && (
              <div className="space-y-1 text-sm">
                <p className="text-muted-foreground">Pages that need a manual check:</p>
                <ul className="space-y-0.5">
                  {data.pages_needing_manual_check.map((page) => (
                    <li key={page.url} className="break-all">
                      {WEB_URL.test(page.url) ? (
                        <a href={page.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                          {page.url}
                        </a>
                      ) : (
                        page.url
                      )}
                      {page.problem ? <span className="text-muted-foreground"> · {page.problem}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        {problem && (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{problem}</p>
        )}
        <Button size="sm" onClick={() => void close()} disabled={closing}>
          {closing ? <Loader2 className="animate-spin" /> : <Check />}
          Close onboarding
        </Button>
      </CardContent>
    </Card>
  )
}

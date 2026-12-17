"use client"

import { confirmDiscardUnsaved, registerUnsavedGuard } from "@/lib/unsaved-guard"
import { useState, useEffect } from "react"
import Link from "next/link"
import useSWR from "swr"
import { Search, Star, RefreshCw, ChevronRight, Info, Lock } from "lucide-react"
import { api, ApiError, withQuery } from "@/lib/api"
import {
  agentCanOffer,
  bulkEdit,
  canBePreferred,
  contains,
  hasRateMapping,
  isOffered,
  isSelectable,
  matchesFilter,
  pmsLines,
  RATE_MAPPING_PMS,
  withLiveRooms,
  settingsPolicyRooms,
  type BulkChange,
  type HotelPolicies,
  type Plan,
  type RateFilter,
  restrictionText,
} from "@/lib/rate-mapping"
import { useCurrentUser } from "@/lib/current-user-context"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"

type Catalog = {
  provider: string
  strict: boolean
  preferred: string | null
  legacy: string[]
  plans: Plan[]
  revision: string
  hotel_policies?: HotelPolicies | null
}

type Offer = {
  room_name: string
  rate_name: string
  rate_code: string
  rate_description?: string
  currency: string
  nightly_rate_before_tax: string
  total_before_tax: string
  cancel_policy_summary?: string
  deposit_policy_summary?: string
  included_in_rate: { name: string }[]
}

const path = (id: string) => "/api/v1/admin/hotels/" + encodeURIComponent(id) + "/rate-mapping"
const fetchCatalog = (url: string) => api<Catalog>(url)
const options = { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false }
const selectStyle = "rounded-md border bg-background px-3 py-2 text-sm"
const muted = "text-xs text-muted-foreground"
function message(e: unknown) {
  if (e instanceof ApiError) {
    const detail = (e.body as { detail?: unknown })?.detail
    if (typeof detail === "string") return detail
  }
  return "Could not load or save rates. Please try again."
}
const FILTERS: [RateFilter, string][] = [
  ["all", "All"],
  ["offered", "Offered"],
  ["unreviewed", "Unreviewed"],
  ["not_offered", "Not offered"],
]
const SettingsLink = ({ children }: { children: string }) => (
  <Link
    className="underline"
    href="/settings#advanced"
    onClick={(e) => {
      if (!confirmDiscardUnsaved()) e.preventDefault()
    }}
  >
    {children}
  </Link>
)
const count = (n: number) => n + (n === 1 ? " rate" : " rates")

export function RatePicker({
  hotelId,
  value,
  onChange,
}: {
  hotelId: string
  value: string
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const { data, error, mutate } = useSWR(open ? path(hotelId) : null, fetchCatalog, options)
  const selected = new Set(value.split(/[\s,]+/).filter(Boolean))
  const choices = new Map<string, string>()
  for (const p of data?.plans ?? []) {
    for (const room of p.rooms) choices.set(room.rate, p.title + " · " + room.name)
  }
  for (const id of selected) if (!choices.has(id)) choices.set(id, "Saved rate outside current catalog")
  return (
    <div className="space-y-2">
      <Button variant="outline" type="button" onClick={() => setOpen(!open)}>
        {open ? "Close list" : "Choose rates"} · {selected.size} selected
      </Button>
      {open && (
        <div className="max-h-64 overflow-auto rounded-md border p-3">
          {error ? (
            <button type="button" onClick={() => mutate()}>
              Catalog unavailable. Retry
            </button>
          ) : !data ? (
            "Loading rates…"
          ) : !choices.size ? (
            "No rates returned."
          ) : null}
          {[...choices].map(([id, label]) => (
            <label key={id} className="flex items-center gap-2 py-1 text-sm">
              <input
                type="checkbox"
                checked={selected.has(id)}
                onChange={(e) => {
                  if (e.target.checked) selected.add(id)
                  else selected.delete(id)
                  onChange([...selected].join("\n"))
                }}
              />
              <span>
                {label} <span className={muted}>{id}</span>
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

export function RateMapping({ hotelId, provider }: { hotelId: string; provider?: string }) {
  const { isPlatformAdmin } = useCurrentUser()
  const supported = hasRateMapping(provider)
  const { data, error, mutate } = useSWR(
    isPlatformAdmin && supported ? path(hotelId) : null,
    fetchCatalog,
    options,
  )
  if (!isPlatformAdmin || !supported)
    return (
      <p className="p-8 text-sm">
        Rate mapping is available to platform admins for OPERA, Cloudbeds and StayNTouch hotels.
      </p>
    )
  if (error)
    return (
      <div className="p-8">
        {message(error)} <Button onClick={() => mutate()}>Retry</Button>
      </div>
    )
  if (!data) return <p className="p-8 text-sm">Reading live plans from the PMS…</p>
  return <Editor key={data.revision} initial={data} url={path(hotelId)} reload={() => mutate()} />
}

function Editor({
  initial,
  url,
  reload,
}: {
  initial: Catalog
  url: string
  reload: () => Promise<unknown>
}) {
  const cb = initial.provider === "cloudbeds"
  const pms = RATE_MAPPING_PMS[initial.provider] ?? "the PMS"
  const [changes, setChanges] = useState<Record<string, Plan>>({})
  const [preferred, setPreferred] = useState(initial.preferred)
  const [strict, setStrict] = useState(initial.strict)
  const [term, setTerm] = useState("")
  const [filter, setFilter] = useState<RateFilter>("all")
  const [selected, setSelected] = useState<string[]>([])
  const [bulkText, setBulkText] = useState(false)
  const [notice, setNotice] = useState("")
  const [draft, setDraft] = useState<Plan | null>(null)
  const [retire, setRetire] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const dirty =
    Object.keys(changes).length > 0 ||
    strict !== initial.strict ||
    preferred !== initial.preferred ||
    retire
  useEffect(
    () => registerUnsavedGuard(() => (dirty || draft || bulkText ? "Discard unsaved rate changes?" : null)),
    [dirty, draft, bulkText],
  )
  const plans = initial.plans.map((p) => (Object.hasOwn(changes, p.code) ? changes[p.code] : p))
  const visible = plans.filter((p) =>
    matchesFilter(p, filter) &&
    [p.title, p.code, p.private, p.name, ...p.rooms.map((r) => r.name)]
      .join(" ")
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  )
  const offered = (p: Plan) => agentCanOffer(p, strict)
  const preferable = plans.filter((p) => canBePreferred(p, strict, initial.preferred))
  const preferredLost = !!preferred && !preferable.some((p) => p.code === preferred)
  const canSave = dirty && !busy && !preferredLost && (!initial.legacy.length || retire)
  const available = plans.filter(offered).length
  const unreviewed = plans.filter((p) => matchesFilter(p, "unreviewed")).length
  const selectable = visible.filter(isSelectable).map((p) => p.code)
  const shownSelected = selectable.filter((code) => selected.includes(code)).length
  const allShown = selectable.length > 0 && shownSelected === selectable.length
  function toggle(codes: string[], on: boolean) {
    setNotice("")
    setSelected((old) => (on ? [...new Set([...old, ...codes])] : old.filter((c) => !codes.includes(c))))
  }
  function applyToSelected(change: BulkChange) {
    setError("")
    const next = { ...changes }
    const skipped: string[] = []
    let applied = 0
    for (const p of plans) {
      if (!selected.includes(p.code)) continue
      const edited = bulkEdit(p, change, cb, initial.hotel_policies)
      if (!edited) skipped.push(p.code)
      else {
        applied++
        if (edited !== p) next[p.code] = edited
      }
    }
    setChanges(next)
    // Skipped plans stay selected, so they can be dealt with next.
    setSelected(skipped)
    setBulkText(false)
    setNotice(
      "Applied to " + count(applied) + (applied ? ". Save changes to make it live." : ".") +
        (skipped.length
          ? " Skipped " + count(skipped.length) + ", still selected: " +
            (cb && (!change.visibility || change.visibility === "offer")
              ? "a Cloudbeds package needs a guest name, inclusions, both policies and approved rooms before it can be offered, and a plan missing from the PMS can only be hidden."
              : "a plan missing from the PMS can only be hidden.")
          : ""),
    )
  }
  const fields = [
    ["name", "Guest-facing name"],
    ["included", "What’s included"],
    ["cancellation", "Cancellation policy"],
    ["deposit", "Deposit and payment policy"],
  ] as const
  const needsPolicy = cb && draft?.visibility === "offer" && !draft.base && !draft.missing
  const policies = cb ? initial.hotel_policies : null
  const fromSettings = draft ? settingsPolicyRooms(draft, policies) : null
  const today = new Date().toLocaleDateString("en-CA")
  async function save() {
    setBusy(true)
    setError("")
    try {
      const edits = Object.values(changes).map((p) => ({
        code: p.code,
        visibility: p.visibility,
        name: p.name,
        description: p.included,
        cancellation: p.cancellation,
        deposit: p.deposit,
        rooms: p.approved,
      }))
      await api(url, {
        method: "PUT",
        body: { revision: initial.revision, preferred, strict, edits, retire_legacy: retire },
      })
      await reload()
      setChanges({})
      setRetire(false)
      setNotice("")
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 pb-40 md:p-8 md:pb-40 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">
            {pms} · {plans.length} rate plans
          </h2>
          <p className={muted}>
            {cb
              ? "Standard rates stay available. New plan rooms require approval. Sample stay starts in 30 days for two nights and two adults."
              : "Live availability and restrictions still apply. Leave policy fields blank to use the PMS terms."}{" "}
            Tick rates to change several at once.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (!dirty || confirm("Discard unsaved changes and reload rates?")) {
                setChanges({})
                setStrict(initial.strict)
                setPreferred(initial.preferred)
                setRetire(false)
                setSelected([])
                setNotice("")
                void reload()
              }
            }}
          >
            <RefreshCw className="size-4" /> Reload
          </Button>
          <Button disabled={!canSave} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {initial.legacy.length > 0 && (
        <div className="rounded-lg border border-amber-400 p-4 space-y-2">
          <b>Review the previous name-based approvals</b>
          {initial.legacy.map((n) => {
            const matches = plans.filter((p) => p.private === n)
            return (
              <p key={n}>
                {n} · {matches.length === 1 ? matches[0].code : "No unique match"} ·{" "}
                {matches.length === 1 && offered(matches[0]) ? "Approved" : "Will be hidden"}
              </p>
            )
          })}
          <label>
            <input type="checkbox" checked={retire} onChange={(e) => setRetire(e.target.checked)} />{" "}
            Replace the previous list with the approvals shown below.
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4 rounded-xl border bg-card p-4">
        <label className="flex items-center gap-2">
          <Star className="size-4" /> Preferred
          <select
            disabled={busy}
            className={selectStyle}
            value={preferred ?? ""}
            onChange={(e) => setPreferred(e.target.value || null)}
          >
            {!initial.preferred && <option value="">No preference</option>}
            {preferredLost && (
              <option disabled value={preferred ?? ""}>
                Replace {preferred}
              </option>
            )}
            {preferable.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name || p.title} ({p.code})
              </option>
            ))}
          </select>
        </label>
        {preferredLost ? (
          <span role="alert" className="text-destructive">
            {preferred} is no longer offered. Choose another preferred rate to save.
          </span>
        ) : (
          !preferable.length && <span className={muted}>Mark a rate as Offer to make it preferred.</span>
        )}
        <div className="flex items-center gap-3 md:ml-auto md:border-l md:pl-6">
          <div>
            <div className="flex items-center gap-1.5">
              <label htmlFor="approved-only" className="font-medium">
                Only offer rates I’ve approved
              </label>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="About approved rates"
                    className="rounded-full text-muted-foreground hover:text-foreground"
                  >
                    <Info className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  side="bottom"
                  align="end"
                  sideOffset={22}
                  collisionPadding={32}
                  className="max-w-xs space-y-2 p-3 text-left text-pretty"
                >
                  {cb ? (
                    <p>
                      Always on for Cloudbeds. The agent quotes the standard rate and the packages you have
                      approved.
                    </p>
                  ) : (
                    <>
                      <p>
                        <b>On:</b> The agent quotes only rate plans marked Offer. New plans added in {pms} stay
                        off sale until you approve them.
                      </p>
                      <p>
                        <b>Off:</b> The agent may also quote plans you haven’t reviewed.
                      </p>
                    </>
                  )}
                  <p>What a guest hears still depends on their dates, availability and restrictions.</p>
                </TooltipContent>
              </Tooltip>
            </div>
            <p
              aria-live="polite"
              className={available ? muted : "text-xs text-destructive"}
            >
              {available
                ? available + " of " + count(plans.length) + " available to the agent"
                : "No rates available to the agent. Approve at least one."}
            </p>
          </div>
          <Switch id="approved-only" checked={strict} disabled={cb || busy} onCheckedChange={setStrict} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show rates">
        {FILTERS.map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant={filter === key ? "default" : "outline"}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label} · {plans.filter((p) => matchesFilter(p, key)).length}
          </Button>
        ))}
        {filter === "offered" && !strict && unreviewed > 0 && (
          <span className={muted}>
            The agent may also offer {count(unreviewed)} you haven’t reviewed.
          </span>
        )}
        <label className="ml-auto flex items-center gap-2">
          <Search className="size-4" />
          <Input
            placeholder="Find rate or room"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </label>
      </div>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-left">
          <thead className="bg-muted/60 text-xs text-muted-foreground">
            <tr>
              <th className="w-10 py-3 pl-4">
                <Checkbox
                  aria-label="Select all rates shown"
                  disabled={busy || !selectable.length}
                  checked={allShown || (shownSelected > 0 && "indeterminate")}
                  onCheckedChange={() => toggle(selectable, !allShown)}
                />
              </th>
              {["Rate plan", "Rooms", "Voice visibility", ""].map((h) => (
                <th key={h} className="px-4 py-3">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((p) => {
              const added = cb && !p.base && offered(p) && p.rooms.some((r) => !contains(p.approved, r))
              return (
                <tr
                  key={p.code}
                  className={"border-t hover:bg-muted/30" + (selected.includes(p.code) ? " bg-muted/50" : "")}
                >
                  <td className="py-3 pl-4">
                    <Checkbox
                      aria-label={"Select " + (p.name || p.title) + " (" + p.code + ")"}
                      title={
                        isSelectable(p)
                          ? undefined
                          : p.base
                            ? "The standard rate is always offered"
                            : "Restricted in the PMS, so it is never offered"
                      }
                      disabled={busy || !isSelectable(p)}
                      checked={selected.includes(p.code)}
                      onCheckedChange={(on) => toggle([p.code], on === true)}
                    />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 font-medium">
                      {preferred === p.code && <Star className="size-4 fill-amber-400 text-amber-500" />}
                      {p.name || p.title} {Object.hasOwn(changes, p.code) && "•"}
                    </div>
                    <span className={muted}>
                      {p.code} {p.private && p.private !== p.title && " · " + p.private}
                    </span>
                    {cb && p.sample != null && (
                      <div className={muted}>{p.sample ? "Seen in sample" : "Absent from sample"}</div>
                    )}
                  </td>
                  <td className="px-4">
                    {p.rooms.length || "—"}
                    {added && <div className="text-xs text-amber-700">Unapproved rooms</div>}
                  </td>
                  <td className="px-4">
                    <span
                      className={
                        isOffered(p) ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"
                      }
                    >
                      {p.missing
                        ? "Missing from PMS"
                        : p.unsupported
                          ? "Not offered · " + restrictionText(p)
                          : p.visibility === "unreviewed"
                            ? "Unreviewed · " + (strict ? "not offered" : "may be offered")
                            : isOffered(p)
                              ? "Offered"
                              : "Hidden"}
                    </span>
                  </td>
                  <td className="p-3 text-right">
                    <Button
                      disabled={busy}
                      variant="ghost"
                      onClick={() =>
                        setDraft(withLiveRooms(p))
                      }
                    >
                      {p.unsupported && !p.missing ? "View" : "Edit"} <ChevronRight className="size-4" />
                    </Button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!visible.length && <p className="p-6 text-muted-foreground">No matching plans.</p>}
      </div>
      {/* Fixed, not sticky: the page shell hides overflow, so sticky would sit below the last rate. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-20 px-4 md:left-64 md:px-8">
        <div
          className={
            "pointer-events-auto mx-auto max-w-5xl space-y-3 rounded-xl border-2 border-primary bg-card p-3 shadow-xl" +
            (selected.length || dirty || notice ? "" : " hidden")
          }
        >
          <div className={notice || dirty ? "flex flex-wrap items-center gap-2" : "sr-only"}>
            <p
              role="status"
              className={"mr-auto max-w-2xl" + (error || preferredLost ? " text-destructive" : "")}
            >
              {error ||
                (preferredLost
                  ? preferred + " is no longer offered. Choose another preferred rate at the top to save."
                  : notice || (dirty ? "You have unsaved changes." : ""))}
            </p>
            {dirty && (
              <Button size="sm" disabled={!canSave} onClick={save}>
                {busy ? "Saving…" : "Save changes"}
              </Button>
            )}
            {!dirty && notice && (
              <Button size="sm" variant="ghost" onClick={() => setNotice("")}>
                Dismiss
              </Button>
            )}
          </div>
          {selected.length > 0 && (
            <div role="group" aria-label="Change selected rates" className="flex flex-wrap items-center gap-2">
              <span className="mr-auto font-medium">
                {count(selected.length)} selected
                {selected.length > shownSelected && (
                  <span className={muted}> · {selected.length - shownSelected} not shown in this view</span>
                )}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => applyToSelected({ visibility: "offer" })}
              >
                Offer
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => applyToSelected({ visibility: "hide" })}
              >
                Don’t offer
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => applyToSelected({ visibility: "unreviewed" })}
              >
                Mark unreviewed
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setBulkText(true)}>
                Set policies and inclusions
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
                Clear
              </Button>
            </div>
          )}
        </div>
      </div>
      <Sheet open={bulkText} onOpenChange={setBulkText}>
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Set policies and inclusions</SheetTitle>
            <SheetDescription>
              Replaces the text on {count(selected.length)}. Leave a field blank to keep what each rate has now.
            </SheetDescription>
          </SheetHeader>
          <form
            className="space-y-4 px-5 pb-6"
            onSubmit={(e) => {
              e.preventDefault()
              applyToSelected(Object.fromEntries(new FormData(e.currentTarget)) as BulkChange)
            }}
          >
            {fields.slice(1).map(([k, label]) => (
              <label key={k} className="grid gap-1">
                {label}
                <Textarea name={k} rows={3} maxLength={k === "included" ? 500 : 600} placeholder="No change" />
              </label>
            ))}
            <Button type="submit">Apply to {count(selected.length)}</Button>
          </form>
        </SheetContent>
      </Sheet>
      {!dirty ? (
        <Preview url={url} />
      ) : (
        <p>Save or discard changes before previewing live availability.</p>
      )}
      <Sheet
        open={!!draft}
        onOpenChange={(open) => {
          if (!open) setDraft(null)
        }}
      >
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          {draft && (
            <>
              <SheetHeader>
                <SheetTitle>{draft.title}</SheetTitle>
                <SheetDescription>
                  {draft.code} · {draft.description || "No PMS description"}
                </SheetDescription>
              </SheetHeader>
              <form
                className="space-y-4 px-5 pb-6"
                onSubmit={(e) => {
                  e.preventDefault()
                  setNotice("")
                  setChanges({ ...changes, [draft.code]: draft })
                  setDraft(null)
                }}
              >
                {cb && draft.sample === false && (
                  <p className="rounded-lg bg-muted p-3 text-sm">
                    Cloudbeds did not return this plan for the sample stay. Check dates, restrictions and
                    the Website/Booking Engine source in Cloudbeds. Approval alone cannot make it
                    available.
                  </p>
                )}
                {needsPolicy && (
                  <p className={muted}>
                    Select at least one room and complete all fields before offering this package.
                  </p>
                )}
                {isSelectable(draft) ? (
                  <label className="grid gap-1">
                    Voice visibility
                    <select
                      className={selectStyle}
                      value={draft.visibility}
                      onChange={(e) =>
                        setDraft({ ...draft, visibility: e.target.value as Plan["visibility"] })
                      }
                    >
                      <option disabled={draft.missing} value="unreviewed">
                        Unreviewed
                      </option>
                      <option disabled={draft.unsupported} value="offer">
                        Offer
                      </option>
                      <option value="hide">Hide</option>
                    </select>
                  </label>
                ) : (
                  <div className="grid gap-1">
                    Voice visibility
                    <p className="flex gap-2 rounded-lg bg-muted p-3">
                      <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span>
                        <b>{draft.base ? "Always offered." : "Not offered."}</b>{" "}
                        {draft.base
                          ? "This is the hotel’s standard rate, so it can’t be hidden."
                          : `This rate is restricted in ${pms}: ${restrictionText(draft)}.`}
                      </span>
                    </p>
                  </div>
                )}
                <fieldset className="space-y-2">
                  <legend className="mb-1 font-medium">Applicable rooms</legend>
                  {draft.rooms.map((r) => (
                    <label className="flex gap-2 items-center" key={r.id + ":" + r.rate}>
                      {needsPolicy && (
                        <input
                          type="checkbox"
                          checked={contains(draft.approved, r)}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              approved: e.target.checked
                                ? [...draft.approved, [r.id, r.rate]]
                                : draft.approved.filter(([id, rate]) => id !== r.id || rate !== r.rate),
                            })
                          }
                        />
                      )}
                      {r.name} <span className={muted}>{cb ? r.rate : r.id}</span>
                    </label>
                  ))}
                </fieldset>
                {(!draft.unsupported || draft.pms) &&
                  fields.map(([k, label]) => {
                    // A restricted rate has nothing to edit, only what the PMS holds.
                    if (draft.unsupported && k === "name") return null
                    const Field = draft.unsupported ? "div" : "label"
                    const covered = k === "cancellation" ? (fromSettings?.covered ?? []) : []
                    const settingsPolicy = covered.length > 0 && policies && (
                      <div className="rounded-lg bg-muted p-3">
                        <p>{policies.cancellation}</p>
                        <p className={"mt-1 " + muted}>
                          {fromSettings?.all
                            ? "The hotel’s policy from Settings."
                            : "The hotel’s policy from Settings, for " +
                              covered.map((r) => r.name).join(", ") +
                              ". Enter the policy for the other rooms below."}{" "}
                          <SettingsLink>Change in Settings</SettingsLink>
                        </p>
                      </div>
                    )
                    if (settingsPolicy && fromSettings?.all)
                      return (
                        <div key={k} className="grid gap-1">
                          {label}
                          {settingsPolicy}
                        </div>
                      )
                    const hotelDeposit = k === "deposit" && policies?.deposit
                    const fromPms = k !== "name" && draft.pms ? pmsLines(draft.pms, k, today) : undefined
                    return (
                      <Field key={k} className="grid gap-1">
                        {label}
                        {settingsPolicy}
                        {fromPms !== undefined && (
                          <div className="rounded-lg bg-muted p-3">
                            {fromPms === null ? (
                              <p>Could not read this from {pms}.</p>
                            ) : fromPms.length ? (
                              fromPms.map((line, i) => <p key={i}>{line}</p>)
                            ) : (
                              <p>{k === "included" ? `No packages in ${pms}` : `No policy in ${pms}`}</p>
                            )}
                            <p className={"mt-1 " + muted}>
                              {k === "included"
                                ? `Packages on this rate in ${pms}.`
                                : draft.unsupported
                                  ? `As set up in ${pms}.`
                                  : `As set up in ${pms}. On a call, the agent uses ${pms}’s terms for the stay’s dates.`}
                            </p>
                          </div>
                        )}
                        {!draft.unsupported && (
                          <Textarea
                            required={needsPolicy && !hotelDeposit}
                            rows={k === "name" ? 1 : 3}
                            maxLength={k === "name" ? 120 : k === "included" ? 500 : 600}
                            placeholder={
                              k === "name"
                                ? draft.title
                                : hotelDeposit
                                  ? hotelDeposit
                                  : needsPolicy
                                    ? "Required"
                                    : cb && k !== "included"
                                      ? "No policy, so the agent has nothing to tell callers"
                                      : fromPms !== undefined
                                        ? `Optional. Type here to replace what ${pms} says`
                                        : "Use PMS or hotel default"
                            }
                            value={draft[k]}
                            onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                          />
                        )}
                        {hotelDeposit && (
                          <span className={muted}>Leave blank to use the hotel’s policy from Settings.</span>
                        )}
                        {k === "cancellation" && policies && !covered.length && (
                          <span className={muted}>
                            {policies.rates
                              ? "This rate isn’t covered by the hotel’s policy in Settings."
                              : "No hotel policy is set in Settings yet."}{" "}
                            <SettingsLink>Open Settings</SettingsLink>
                          </span>
                        )}
                      </Field>
                    )
                  })}
                {(!draft.unsupported || draft.missing) && (
                  <Button
                    type="submit"
                    disabled={
                      (needsPolicy && !draft.approved.length) ||
                      (draft.missing && draft.visibility !== "hide")
                    }
                  >
                    Apply to draft
                  </Button>
                )}
              </form>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}

function Preview({ url }: { url: string }) {
  const [offers, setOffers] = useState<Offer[]>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  return (
    <section className="rounded-xl border bg-card p-5 space-y-4">
      <h2 className="font-semibold">Preview what the agent sees</h2>
      <form
        className="flex flex-wrap gap-3 items-end"
        onSubmit={async (e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          setLoading(true)
          setOffers(undefined)
          setError("")
          try {
            setOffers(
              await api<Offer[]>(
                withQuery(
                  url + "/preview",
                  Object.fromEntries([...data].map(([k, v]) => [k, String(v)])),
                ),
              ),
            )
          } catch (e) {
            setError(message(e))
          } finally {
            setLoading(false)
          }
        }}
      >
        {["check_in", "check_out", "adults", "children"].map((k, i) => (
          <label className="grid gap-1 capitalize" key={k}>
            {k.replace("_", " ")}
            <Input
              required
              name={k}
              type={i < 2 ? "date" : "number"}
              className={i > 1 ? "w-24" : ""}
              min={i === 2 ? 1 : i === 3 ? 0 : undefined}
              defaultValue={i === 2 ? 2 : i === 3 ? 0 : undefined}
            />
          </label>
        ))}
        <Button disabled={loading}>{loading ? "Searching…" : "Preview"}</Button>
      </form>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {offers?.length === 0 && <p>No offers for this stay.</p>}
      {offers?.map((o, i) => (
        <div key={i} className="border-t pt-3">
          <b>
            {o.room_name} · {o.rate_name || o.rate_code}
          </b>
          {(o.total_before_tax || o.nightly_rate_before_tax) && (
            <p>
              {o.currency} {o.total_before_tax || o.nightly_rate_before_tax}{" "}
              {o.total_before_tax ? "per stay" : "per night"} before tax
            </p>
          )}
          <p>
            {[o.rate_description, ...o.included_in_rate.map((a) => a.name)].filter(Boolean).join(" · ")}
          </p>
          <p className={muted}>
            {[o.cancel_policy_summary, o.deposit_policy_summary].filter(Boolean).join(" · ")}
          </p>
        </div>
      ))}
    </section>
  )
}

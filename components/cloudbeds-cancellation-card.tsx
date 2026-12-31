"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Loader2, RefreshCw, ShieldCheck, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { RatePicker } from "@/components/rate-mapping"
import { draftKey } from "@/lib/drafts"
import { useUnsavedGuards } from "@/lib/use-unsaved-guard"
import { describeApiError } from "@/lib/api-error"
import { cancellationSentence } from "@/lib/cloudbeds-policy"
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
import {
  fetchCloudbedsCancellationSetup,
  removeCloudbedsCancellation,
  saveCloudbedsCancellationSetup,
  type CloudbedsCancellationSetup,
  type CloudbedsPolicyMode,
} from "@/lib/api"

// `s-3` and `s-3-1` are the same hotel-owned source; the server stores `s-3`.
function sourceKey(id: string): string {
  const match = /^s-(\d+)(?:-1)?$/.exec(id.trim())
  return match ? `s-${match[1]}` : id.trim()
}

function parseRateIds(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((part) => part.trim()).filter(Boolean))]
}

const POLICY_SOURCES: { mode: CloudbedsPolicyMode; label: string; detail: string }[] = [
  {
    mode: "smart",
    label: "Cloudbeds Smart Policies",
    detail:
      "Cancellation eligibility is determined from the policy attached to each Cloudbeds reservation. Reservations with penalties or unverifiable terms are referred to hotel staff.",
  },
  {
    mode: "legacy",
    label: "Hotel-defined cancellation rule",
    detail:
      "Only for hotels where every approved reservation follows the one rule you enter below. The agent does not check it against Cloudbeds.",
  },
]

// The typed fields count only in `legacy` mode, so an edit hidden by switching
// to Smart Policies is not an unsaved change.
function formKey(
  mode: CloudbedsPolicyMode | null, phone: boolean, sources: Set<string>, rateIds: string[],
  deposit: string, typed: [days: string, time: string, details: string],
): string {
  return draftKey([mode ?? "", phone, sources, rateIds, deposit, ...(mode === "legacy" ? typed : [])])
}

export function CloudbedsCancellationCard({ hotelId }: { hotelId: string }) {
  const [setup, setSetup] = useState<CloudbedsCancellationSetup | null>(null)
  // Null until the hotel chooses: there is no safe default.
  const [mode, setMode] = useState<CloudbedsPolicyMode | null>(null)
  const [phone, setPhone] = useState(false)
  const [sources, setSources] = useState<Set<string>>(new Set())
  const [rateIdsText, setRateIdsText] = useState("")
  const [days, setDays] = useState("")
  const [time, setTime] = useState("")
  const [details, setDetails] = useState("")
  const [deposit, setDeposit] = useState("")
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [savedDraft, setSavedDraft] = useState("")

  const applySetup = useCallback((next: CloudbedsCancellationSetup) => {
    setSetup(next)
    const mode = next.saved?.policy_mode ?? null
    const phone = next.saved?.phone_cancellation ?? false
    const sources = new Set((next.saved?.allowed_sources ?? []).map((ref) => ref.id))
    const rateIdsText = (next.saved?.allowed_rate_ids ?? []).join("\n")
    const days = String(next.saved?.free_until_days_before_arrival ?? "")
    const time = next.saved?.free_until_time ?? ""
    const details = next.saved?.policy_details ?? ""
    const deposit = next.deposit_policy
    setMode(mode)
    setPhone(phone)
    setSources(sources)
    setRateIdsText(rateIdsText)
    setDays(days)
    setTime(time)
    setDetails(details)
    setDeposit(deposit)
    setSavedDraft(formKey(mode, phone, sources, parseRateIds(rateIdsText), deposit, [days, time, details]))
    setError(null)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      applySetup(await fetchCloudbedsCancellationSetup(hotelId))
    } catch (cause) {
      setError(describeApiError(cause))
    } finally {
      setLoading(false)
    }
  }, [hotelId, applySetup])

  useEffect(() => {
    void load()
  }, [load])

  const rateIds = useMemo(() => parseRateIds(rateIdsText), [rateIdsText])
  const badRateIds = rateIds.filter((id) => !/^\d+$/.test(id))
  const daysNumber = /^\d+$/.test(days.trim()) ? Number(days.trim()) : null
  const daysValid = daysNumber !== null && daysNumber <= 365
  const deadlineValid = daysValid && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
  const missing = [
    !mode && "a cancellation policy source",
    mode === "legacy" && !deadlineValid && "a free-cancellation deadline (0 to 365 days, and a time)",
    (!rateIds.length || badRateIds.length > 0) && "at least one rate",
    phone && !sources.size && "at least one booking source",
  ].filter(Boolean)

  const needsReview =
    !!setup &&
    !setup.ready &&
    (!!setup.saved || setup.validation_errors.some((text) => !text.includes("setup is missing")))
  const status = setup?.ready
    ? setup.saved?.phone_cancellation
      ? "Phone cancellation on"
      : "Policy saved"
    : needsReview
      ? "Needs review"
      : "Not configured"

  const ownSources = useMemo(
    () => (setup?.catalogs.sources ?? []).filter((item) => !item.third_party),
    [setup],
  )
  const thirdPartyCount = (setup?.catalogs.sources.length ?? 0) - ownSources.length

  const toggle = (id: string) => {
    setSources((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const dirty = setup !== null && formKey(mode, phone, sources, rateIds, deposit, [days, time, details]) !== savedDraft
  useUnsavedGuards(dirty, "You have unsaved cancellation and deposit policy changes. Leave anyway?")

  const save = async () => {
    if (missing.length || !mode) return
    setSaving(true)
    try {
      applySetup(
        await saveCloudbedsCancellationSetup(hotelId, {
          phone_cancellation: phone,
          allowed_source_ids: [...sources],
          allowed_rate_ids: rateIds,
          deposit_policy: deposit,
          ...(mode === "legacy"
            ? {
                policy_mode: mode,
                free_until_days_before_arrival: Number(days.trim()),
                free_until_time: time,
                policy_details: details,
              }
            : { policy_mode: mode }),
        }),
      )
      toast.success("Cancellation and deposit policy saved.")
    } catch (cause) {
      const message = describeApiError(cause)
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    setSaving(true)
    try {
      await removeCloudbedsCancellation(hotelId)
      await load()
      toast.success("Cancellation and deposit policy removed.")
    } catch (cause) {
      const message = describeApiError(cause)
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
      setConfirmRemove(false)
    }
  }

  return (
    <>
      <Card className="col-span-2 border-border">
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <ShieldCheck className="h-5 w-5 text-primary" />
              </div>
              <div>
                <CardTitle className="text-base">Cancellation &amp; deposit policy</CardTitle>
                <CardDescription className="text-xs">
                  Choose where the hotel&apos;s cancellation policy comes from. The agent tells
                  callers that policy and follows it.
                </CardDescription>
              </div>
            </div>
            {setup && (
              <span
                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${
                  setup.ready ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                }`}
              >
                {status}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading from Cloudbeds…
            </div>
          ) : error && !setup ? (
            <div className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">
              {error}
            </div>
          ) : setup ? (
            <>
              {error && (
                <div className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">
                  {error}
                </div>
              )}
              {needsReview && (
                <ul className="list-disc space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 pl-7 text-sm text-amber-900">
                  {setup.validation_errors.map((message) => <li key={message}>{message}</li>)}
                </ul>
              )}

              <div className="space-y-2">
                <Label id="cloudbeds-policy-source">Cancellation policy source</Label>
                <RadioGroup
                  aria-labelledby="cloudbeds-policy-source"
                  value={mode ?? ""}
                  onValueChange={(value) => setMode(value as CloudbedsPolicyMode)}
                >
                  {POLICY_SOURCES.map((source) => (
                    <label
                      key={source.mode}
                      className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:bg-muted/50 has-[[data-state=checked]]:border-primary/60 has-[[data-state=checked]]:bg-primary/5"
                    >
                      <RadioGroupItem value={source.mode} className="mt-0.5" />
                      <span>
                        <span className="block text-sm font-medium text-foreground">{source.label}</span>
                        <span className="block text-xs text-muted-foreground">{source.detail}</span>
                      </span>
                    </label>
                  ))}
                </RadioGroup>
              </div>

              {mode === "legacy" && <div className="space-y-2">
                <Label>Free cancellation until</Label>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Input
                    aria-label="Days before arrival"
                    className="w-20"
                    inputMode="numeric"
                    value={days}
                    onChange={(event) => setDays(event.target.value)}
                  />
                  days before arrival at
                  <Input
                    aria-label="Time, hotel local"
                    className="w-32"
                    type="time"
                    value={time}
                    onChange={(event) => setTime(event.target.value.slice(0, 5))}
                  />
                  <span className="text-xs text-muted-foreground">
                    hotel time. 0 days means the arrival day.
                  </span>
                </div>
              </div>}

              <div className="space-y-2">
                <Label>{mode === "smart" ? "Approved rates" : "Applies to rates"}</Label>
                <p className="text-xs text-muted-foreground">
                  {mode === "smart"
                    ? "The agent cancels by phone only on these rates."
                    : "For any other rate, enter its policy on the Rate Mapping page."}
                </p>
                <RatePicker key={hotelId} hotelId={hotelId} value={rateIdsText} onChange={setRateIdsText} />
                {badRateIds.length > 0 && (
                  <p className="text-xs text-destructive">
                    Rate IDs are digits only: {badRateIds.join(", ")}
                  </p>
                )}
              </div>

              {mode === "legacy" && <div className="space-y-2">
                <Label htmlFor="cloudbeds-policy-details">After the deadline (optional)</Label>
                <Textarea
                  id="cloudbeds-policy-details"
                  rows={2}
                  maxLength={600}
                  value={details}
                  onChange={(event) => setDetails(event.target.value)}
                  placeholder="After that, the full stay is charged."
                />
              </div>}

              <div className="space-y-2">
                <Label htmlFor="cloudbeds-deposit-policy">Deposit policy (optional)</Label>
                <p className="text-xs text-muted-foreground">
                  {mode === "smart"
                    ? "Kept on file. While Smart Policies are on, the agent gives the payment terms Cloudbeds sends instead."
                    : "Used for every rate, unless a rate has its own deposit policy in Rate Mapping."}
                </p>
                <Textarea
                  id="cloudbeds-deposit-policy"
                  rows={2}
                  maxLength={600}
                  value={deposit}
                  onChange={(event) => setDeposit(event.target.value)}
                  placeholder="The full stay is charged at booking."
                />
              </div>

              <div className="rounded-md border border-border bg-muted/30 p-3 text-sm" aria-live="polite">
                <div className="font-medium">What the agent will tell callers</div>
                {mode === "smart" ? (
                  <p className="mt-1">
                    The terms Cloudbeds applies to the caller&apos;s own dates or reservation. If they
                    can&apos;t be checked, the agent doesn&apos;t guess and refers the caller to the
                    Front Desk.
                  </p>
                ) : !mode ? (
                  <p className="mt-1 text-muted-foreground">Choose a policy source first.</p>
                ) : deadlineValid && daysNumber !== null ? (
                  <>
                    <p className="mt-1">“{cancellationSentence(daysNumber, time, details)}”</p>
                    {deposit.trim() && <p className="mt-1">“{deposit.trim()}”</p>}
                    <p className="mt-2 text-xs text-muted-foreground">
                      On a call, the agent also gives the exact date for the caller&apos;s stay.
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-muted-foreground">Enter the deadline to see the sentence.</p>
                )}
                {setup.legacy_cancel_policy && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Saving replaces the current wording: “{setup.legacy_cancel_policy}”
                  </p>
                )}
              </div>

              <div className="space-y-4 border-t border-border pt-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <Label htmlFor="cloudbeds-phone-cancellation">Let callers cancel by phone</Label>
                    <p className="mt-1 text-xs text-muted-foreground">
                      The agent cancels only while it is free to cancel: one room, arriving after today,
                      nothing paid, on a rate and source approved here. Cloudbeds emails the guest.
                      Everything else goes to the Front Desk.
                    </p>
                  </div>
                  <Switch
                    id="cloudbeds-phone-cancellation"
                    checked={phone}
                    onCheckedChange={setPhone}
                  />
                </div>
                {phone && (
                  <div className="space-y-2">
                    <Label>Approved booking sources</Label>
                    <p className="text-xs text-muted-foreground">
                      Travel-site bookings ({thirdPartyCount} source(s) not shown) are never
                      cancelled on a call: the guest is told to cancel with the site they booked on.
                    </p>
                  <div className="overflow-x-auto rounded-md border border-border">
                    <table className="w-full text-sm">
                      <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">Allow</th>
                          <th className="px-3 py-2 font-medium">Source</th>
                          <th className="px-3 py-2 font-medium">ID</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ownSources.map((item) => {
                          const key = sourceKey(item.id)
                          const checked = sources.has(key)
                          return (
                            <tr
                              className={`border-t border-border ${item.active ? "" : "opacity-60"}`}
                              key={item.id}
                            >
                              <td className="px-3 py-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggle(key)}
                                  disabled={!item.active && !checked}
                                  aria-label={`Allow ${item.name}`}
                                />
                              </td>
                              <td className="px-3 py-2">{item.name}</td>
                              <td className="px-3 py-2 font-mono">{item.id}</td>
                              <td className="px-3 py-2">{item.active ? "Active" : "Inactive"}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  </div>
                )}
              </div>

              {missing.length > 0 && (
                <p className="text-xs text-muted-foreground">Still needed: {missing.join("; ")}.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void save()} disabled={missing.length > 0 || saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save policy
                </Button>
                <Button variant="outline" onClick={() => void load()} disabled={loading || saving}>
                  <RefreshCw className="mr-2 h-4 w-4" /> Refresh from Cloudbeds
                </Button>
                {(setup.saved || setup.deposit_policy || setup.legacy_cancel_policy) && (
                  <Button variant="destructive" onClick={() => setConfirmRemove(true)} disabled={saving}>
                    <Trash2 className="mr-2 h-4 w-4" /> Remove policy
                  </Button>
                )}
              </div>
            </>
          ) : null}
        </CardContent>
      </Card>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the cancellation and deposit policy?</AlertDialogTitle>
            <AlertDialogDescription>
              From the next call, the agent has no hotel-wide policy to tell callers and can&apos;t
              cancel by phone or change a stay&apos;s dates. To
              stop phone cancellation only, switch it off instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep policy</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()} className="bg-destructive text-white">
              Remove policy
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

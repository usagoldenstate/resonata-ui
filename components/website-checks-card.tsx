"use client"

// Settings (and the setup wizard's knowledge step): where a hotel's website
// checks are set up. Platform admins edit (`can_edit`) and may ask for a
// check now; everyone else with access to the hotel sees the status.

import { useState } from "react"
import useSWR, { useSWRConfig } from "swr"
import { toast } from "sonner"
import { ExternalLink, Globe2, Loader2, RefreshCw, Save, ScanSearch } from "lucide-react"

import { TagInput } from "@/components/tag-input"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { OptionSelect } from "@/components/ui/option-select"
import { Switch } from "@/components/ui/switch"
import { ApiError, apiConflict } from "@/lib/api"
import {
  SHARED_LINES_NOTICE,
  describeRun,
  fetchWebsiteChecks,
  formatWhen,
  humanize,
  isHttpsUrl,
  requestWebsiteScan,
  updateWebsiteChecks,
  updateWebsitePage,
  websiteChecksKey,
  type WebsiteChecks,
  type WebsitePageInclusion,
  type WebsitePageItem,
  type WebsiteRunSummary,
} from "@/lib/website-checks"

type Form = {
  config_revision: number | null
  enabled: boolean
  property_url: string
  approved_roots: string[]
  include_urls: string[]
  exclude_urls: string[]
}

function formOf(data: WebsiteChecks): Form {
  return {
    config_revision: data.config_revision,
    enabled: data.enabled,
    property_url: data.property_url ?? "",
    approved_roots: data.approved_roots ?? [],
    include_urls: data.include_urls ?? [],
    exclude_urls: data.exclude_urls ?? [],
  }
}

const INCLUSION_OPTIONS: { value: WebsitePageInclusion; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "included", label: "Always check" },
  { value: "excluded", label: "Never check" },
]

const FETCH_STATE_LABELS: Record<WebsitePageItem["fetch_state"], string> = {
  pending: "Not checked yet",
  ok: "Checked",
  failed: "Could not read",
  skipped: "Skipped",
  blocked: "Blocked",
  needs_review: "Needs review",
}

const MATCH_LABELS: Record<WebsitePageItem["property_match"], string> = {
  match: "This hotel",
  unknown: "Not sure",
  mismatch: "Another property",
}

export function errorMessage(error: unknown): string {
  const conflict = apiConflict(error)
  if (conflict?.message) return conflict.message
  if (error instanceof ApiError) {
    const detail = (error.body as { detail?: unknown } | undefined)?.detail
    if (typeof detail === "string") return detail
    if (Array.isArray(detail)) {
      return detail.map((d) => (d as { msg?: string }).msg ?? "").filter(Boolean).join("; ") || error.message
    }
    return error.message
  }
  return error instanceof Error ? error.message : String(error)
}

export function RunLine({ run, label = "Last check" }: { run: WebsiteRunSummary; label?: string }) {
  const { label: status, detail, tone } = describeRun(run)
  const toneClass = {
    ok: "text-emerald-700 dark:text-emerald-400",
    warn: "text-amber-700 dark:text-amber-400",
    error: "text-destructive",
    muted: "text-muted-foreground",
  }[tone]
  return (
    <p className="text-sm">
      <span className="text-muted-foreground">{label}: </span>
      <span className={`font-medium ${toneClass}`}>{status}</span>
      {run.finished_at || run.started_at ? (
        <span className="text-muted-foreground"> · {formatWhen(run.finished_at ?? run.started_at)}</span>
      ) : null}
      {detail ? <span className="block text-xs text-muted-foreground">{detail}</span> : null}
    </p>
  )
}

export function WebsiteChecksCard({
  hotelId,
  compact = false,
}: {
  hotelId: string
  // The setup wizard shows the settings without the pages table.
  compact?: boolean
}) {
  return <WebsiteChecksForm key={hotelId} hotelId={hotelId} compact={compact} />
}

function WebsiteChecksForm({ hotelId, compact }: { hotelId: string; compact: boolean }) {
  const { mutate: globalMutate } = useSWRConfig()
  const { data, error, isLoading, mutate } = useSWR(
    websiteChecksKey(hotelId),
    ([, hid]) => fetchWebsiteChecks(hid),
    {
      // Follow a queued or running check until it finishes.
      refreshInterval: (latest) => (latest?.running || latest?.scan_requested_at ? 15000 : 0),
    },
  )

  const [draft, setForm] = useState<Form | null>(null)
  const [saving, setSaving] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [pagePending, setPagePending] = useState<string | null>(null)

  // Keep the revision the user actually edited across background refreshes.
  const form = draft ?? (data ? formOf(data) : null)
  const dirty = draft !== null && data && JSON.stringify(draft) !== JSON.stringify(formOf(data))

  if (error && !data) {
    return (
      <Shell compact={compact}>
        <p className="text-sm text-destructive">{errorMessage(error)}</p>
        <Button size="sm" variant="outline" onClick={() => void mutate()}>
          <RefreshCw className="mr-2 h-4 w-4" />
          Try again
        </Button>
      </Shell>
    )
  }
  if (!data || !form) {
    return (
      <Shell compact={compact}>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Loading website checks...
        </p>
      </Shell>
    )
  }

  const canEdit = data.can_edit
  const urlProblem = form.property_url.trim() ? isHttpsUrl(form.property_url.trim()) : null
  const needsUrl = form.enabled && !form.property_url.trim()
  const ruleCount = form.approved_roots.length + form.include_urls.length + form.exclude_urls.length
  const queued = Boolean(data.scan_requested_at) || data.running

  const save = async () => {
    setSaving(true)
    try {
      const saved = await updateWebsiteChecks(hotelId, {
        enabled: form.enabled,
        property_url: form.property_url.trim(),
        approved_roots: form.approved_roots,
        include_urls: form.include_urls,
        exclude_urls: form.exclude_urls,
        config_revision: form.config_revision,
      })
      await mutate(saved, { revalidate: false })
      setForm(null)
      toast.success(
        saved.enabled && !data.enabled
          ? "Website checks are on. The first check is queued."
          : "Website check settings saved.",
      )
      void globalMutate((key) => Array.isArray(key) && key[0] === "website-suggestions" && key[1] === hotelId)
    } catch (e) {
      if (apiConflict(e)?.code === "settings_changed") {
        toast.error("Settings changed elsewhere. Your edits are still here. Copy them before discarding to load the latest settings.")
        await mutate()
      } else {
        toast.error(errorMessage(e))
      }
    } finally {
      setSaving(false)
    }
  }

  const scan = async () => {
    setScanning(true)
    try {
      const result = await requestWebsiteScan(hotelId)
      toast.success(result.already_queued ? "A check is already queued." : "Check queued. Results show up here and on KB Suggestions.")
      await mutate()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setScanning(false)
    }
  }

  const setInclusion = async (page: WebsitePageItem, inclusion: WebsitePageInclusion) => {
    setPagePending(page.id)
    try {
      const updated = await updateWebsitePage(hotelId, page.id, inclusion, form.config_revision)
      const applyPage = <T extends Pick<Form, "include_urls" | "exclude_urls">>(current: T) => ({
        ...current,
        config_revision: updated.config_revision,
        include_urls: current.include_urls.filter((url) => url !== page.url || inclusion === "included"),
        exclude_urls: current.exclude_urls.filter((url) => url !== page.url || inclusion === "excluded"),
      })
      setForm((current) => current && applyPage(current))
      await mutate(
        (current) =>
          current && {
            ...applyPage(current),
            pages: current.pages.map((p) => (p.id === updated.id ? updated : p)),
          },
        { revalidate: false },
      )
    } catch (e) {
      if (apiConflict(e)?.code === "settings_changed") await mutate()
      toast.error(errorMessage(e))
    } finally {
      setPagePending(null)
    }
  }

  return (
    <Shell compact={compact}>
      {data.paused_globally && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
          Website checks are paused for every hotel right now. Nothing is checked until Resonata
          turns them back on. Your settings are kept.
        </div>
      )}
      {data.shared_lines && (
        <div className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          {SHARED_LINES_NOTICE}
        </div>
      )}

      <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/50 p-4">
        <div>
          <Label htmlFor={`website-checks-enabled-${hotelId}`} className="text-sm font-medium">
            Weekly checks
          </Label>
          <p className="text-xs text-muted-foreground">
            {canEdit
              ? data.enabled ? "Checks run once a week." : "Save with weekly checks on to queue the first scan."
              : "Resonata turns this on and chooses the pages."}
          </p>
        </div>
        <Switch
          id={`website-checks-enabled-${hotelId}`}
          checked={form.enabled}
          disabled={!canEdit || saving}
          onCheckedChange={(checked) => setForm({ ...form, enabled: checked })}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`website-checks-url-${hotelId}`} className="text-xs text-muted-foreground">
          Property website
        </Label>
        {canEdit ? (
          <Input
            id={`website-checks-url-${hotelId}`}
            type="url"
            aria-describedby={`website-hint-${hotelId}`}
            value={form.property_url}
            disabled={saving}
            placeholder="https://www.example.com/"
            aria-invalid={Boolean(urlProblem || needsUrl)}
            onChange={(e) => setForm({ ...form, property_url: e.target.value })}
          />
        ) : form.property_url ? (
          <a
            href={form.property_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 break-all text-sm text-primary hover:underline"
          >
            {form.property_url}
            <ExternalLink className="h-3 w-3 flex-shrink-0" />
          </a>
        ) : (
          <p className="text-sm text-muted-foreground">Not set.</p>
        )}
        {canEdit && (
          <p id={`website-hint-${hotelId}`} className={`text-xs ${urlProblem || needsUrl ? "text-destructive" : "text-muted-foreground"}`}>
            {urlProblem ?? (needsUrl ? "Enter the website before turning checks on." : "The hotel's own home page. Public https:// addresses only.")}
          </p>
        )}
      </div>

      {canEdit ? (
        <details className="rounded-xl border border-border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            Sites and page rules
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {ruleCount ? `${ruleCount} configured` : "Optional"}
            </span>
          </summary>
          <div className="grid gap-4 px-4 pb-4 md:grid-cols-2 md:[&>:first-child]:col-span-2">
            <TagInput
              id={`website-checks-roots-${hotelId}`}
              label="Other approved sites or paths"
              hint="For example a booking site or the hotel's section of a chain site. Only approved paths are followed."
              values={form.approved_roots}
              onChange={(approved_roots) => setForm({ ...form, approved_roots })}
              disabled={saving}
              placeholder="https://book.example.com/boston/"
              separators={/[\s,]+/}
              validate={isHttpsUrl}
              noun="sites"
            />
            <TagInput
              id={`website-checks-include-${hotelId}`}
              label="Pages to always check"
              hint="Pinned pages are checked first, every time."
              values={form.include_urls}
              onChange={(include_urls) => setForm({ ...form, include_urls })}
              disabled={saving}
              placeholder="https://www.example.com/parking"
              separators={/[\s,]+/}
              validate={isHttpsUrl}
              noun="pages"
            />
            <TagInput
              id={`website-checks-exclude-${hotelId}`}
              label="Pages to never check"
              hint="For example press releases or another property's pages."
              values={form.exclude_urls}
              onChange={(exclude_urls) => setForm({ ...form, exclude_urls })}
              disabled={saving}
              placeholder="https://www.example.com/press"
              separators={/[\s,]+/}
              validate={isHttpsUrl}
              noun="pages"
            />
          </div>
        </details>
      ) : (
        <ReadOnlyLists data={data} />
      )}

      {canEdit && dirty && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => void save()}
            disabled={saving || pagePending !== null || Boolean(urlProblem) || needsUrl}
          >
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            {saving ? "Saving..." : "Save changes"}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setForm(null)}>
            Discard changes
          </Button>
        </div>
      )}

      {(data.enabled || data.last_run || queued) && (
        <div className="space-y-2 border-t pt-4" aria-live="polite">
          {data.last_run ? (
            <RunLine run={data.last_run} />
          ) : (
            <p className="text-sm text-muted-foreground">No check has run yet.</p>
          )}
          {data.last_successful_run && data.last_successful_run.id !== data.last_run?.id ? (
            <RunLine run={data.last_successful_run} label="Last complete check" />
          ) : null}
          <p className="text-sm">
            <span className="text-muted-foreground">Next check: </span>
            {data.enabled ? (data.paused_globally ? "Paused" : formatWhen(data.next_run_at)) : "Off"}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!data.enabled || scanning || queued || dirty || data.paused_globally}
                onClick={() => void scan()}
                title={data.enabled ? undefined : "Turn website checks on first."}
              >
                {scanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ScanSearch className="mr-2 h-4 w-4" />}
                Scan now
              </Button>
            )}
            {canEdit && dirty && data.enabled && <span className="text-xs text-muted-foreground">Save or discard changes before scanning.</span>}
            {data.running ? (
              <Badge variant="secondary">Checking now</Badge>
            ) : data.scan_requested_at ? (
              <Badge variant="secondary">Check queued {formatWhen(data.scan_requested_at)}</Badge>
            ) : null}
          </div>
        </div>
      )}

      {!compact && <PagesTable pages={data.pages} canEdit={canEdit && !saving} pendingId={pagePending} onChange={setInclusion} />}
    </Shell>
  )
}

function Shell({ compact, children }: { compact: boolean; children: React.ReactNode }) {
  return (
    <Card className="border-border lg:col-span-2">
      <CardHeader className="pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
            <Globe2 className="h-5 w-5 text-primary" />
          </div>
          <div>
            <CardTitle className="text-base">
              {compact ? "Keep this knowledge current" : "Website checks"}
            </CardTitle>
            <CardDescription className="text-xs">
              Compare the hotel website with the knowledge base. Review differences in KB Suggestions before changing any answers.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  )
}

function ReadOnlyLists({ data }: { data: WebsiteChecks }) {
  const lists: [string, string[]][] = [
    ["Other approved sites or paths", data.approved_roots],
    ["Pages to always check", data.include_urls],
    ["Pages to never check", data.exclude_urls],
  ]
  return (
    <dl className="grid gap-3 text-sm md:grid-cols-3">
      {lists.map(([label, values]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 space-y-0.5">
            {values.length === 0 ? (
              <span className="text-muted-foreground">None</span>
            ) : (
              values.map((v) => (
                <span key={v} className="block break-all">
                  {v}
                </span>
              ))
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function PagesTable({
  pages,
  canEdit,
  pendingId,
  onChange,
}: {
  pages: WebsitePageItem[]
  canEdit: boolean
  pendingId: string | null
  onChange: (page: WebsitePageItem, inclusion: WebsitePageInclusion) => void
}) {
  if (pages.length === 0) {
    return <p className="text-sm text-muted-foreground">No pages found yet. They appear after the first check.</p>
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Page</th>
            <th className="px-3 py-2 font-medium">State</th>
            <th className="px-3 py-2 font-medium">Property</th>
            <th className="px-3 py-2 font-medium">Last checked</th>
            <th className="px-3 py-2 font-medium">Check it</th>
          </tr>
        </thead>
        <tbody>
          {pages.map((page) => (
            <tr key={page.id} className="border-t border-border align-top">
              <td className="max-w-xs px-3 py-2">
                <a
                  href={page.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all text-primary hover:underline"
                >
                  {page.title || page.url}
                </a>
                {page.title ? <span className="block break-all text-xs text-muted-foreground">{page.url}</span> : null}
              </td>
              <td className="px-3 py-2">
                <span className={page.fetch_state === "ok" ? "" : "text-amber-700 dark:text-amber-400"}>
                  {FETCH_STATE_LABELS[page.fetch_state] ?? humanize(page.fetch_state)}
                </span>
                {page.problem ? <span className="block text-xs text-muted-foreground">{page.problem}</span> : null}
              </td>
              <td className="px-3 py-2">
                <span className={page.property_match === "mismatch" ? "text-destructive" : ""}>
                  {MATCH_LABELS[page.property_match] ?? humanize(page.property_match)}
                </span>
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatWhen(page.last_checked_at)}</td>
              <td className="px-3 py-2">
                {canEdit ? (
                  <div className="flex items-center gap-2">
                    <OptionSelect
                      aria-label={`How to check ${page.url}`}
                      value={page.inclusion}
                      onValueChange={(value) => onChange(page, value as WebsitePageInclusion)}
                      options={INCLUSION_OPTIONS}
                      disabled={pendingId !== null}
                      className="w-36"
                    />
                    {pendingId === page.id ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
                  </div>
                ) : (
                  INCLUSION_OPTIONS.find((o) => o.value === page.inclusion)?.label ?? page.inclusion
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

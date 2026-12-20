"use client"

import { useEffect, useRef, useState } from "react"
import { AlertTriangle, Check, ExternalLink, FileText, Globe, Info, Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useCurrentUser } from "@/lib/current-user-context"
import {
  editorLabel, isResolved, needsReview, safeLink, sourceLabel, sources, weaklySourced,
  type Attribution, type Citation, type Resolution,
} from "@/lib/kb-sources"

const sites: Record<string, string> = {
  website: "Hotel website", google: "Google Business", tripadvisor: "TripAdvisor", ota: "OTA listing",
}
const icons = { web: Globe, document: FileText, manual: Pencil }

function SourceList({ list, admin }: { list: Citation[]; admin: boolean }) {
  // Combine cells from the same source into one readable block.
  const groups = new Map<string, { source: Citation; lines: string[] }>()
  for (const c of list) {
    const key = JSON.stringify([c.kind, c.ref, c.url, c.site, c.at, c.platform, c.author, c.author_name, c.pending])
    const group = groups.get(key) ?? { source: c, lines: [] as string[] }
    group.lines.push((c.column ? c.column + ": " : "") + (c.text || "Cleared"))
    groups.set(key, group)
  }
  return Array.from(groups.values()).map(({ source: c, lines }, i) => {
    const Icon = icons[c.kind] ?? Info
    const href = safeLink(c.url)
    const title = sourceLabel(c, admin)
    return (
      <div key={i} className="space-y-1.5 border-t py-3 last:pb-0">
        <div className="flex items-center gap-1.5 font-medium">
          <Icon className="size-3.5" />
          {c.kind === "web" ? sites[c.site ?? ""] ?? title : title}
        </div>
        <p className="whitespace-pre-line">{lines.join("\n")}</p>
        {c.kind === "web" && (
          <>
            {c.title && <p className="text-muted-foreground">{c.title}</p>}
            {href ? (
              <a className="text-primary underline underline-offset-2" href={href} target="_blank" rel="noopener noreferrer">
                {href} <ExternalLink className="inline size-3" />
              </a>
            ) : <p className="text-muted-foreground">Link not recorded</p>}
            {c.excerpt && <blockquote className="border-l-2 pl-2 text-muted-foreground">{c.excerpt}</blockquote>}
          </>
        )}
        {c.ref && <p>{c.kind === "manual" && "Based on "}{c.ref}</p>}
        {title === "Manual edit" && editorLabel(c) && <p>{editorLabel(c)}</p>}
        <p className="text-muted-foreground">
          {c.pending ? "Unsaved" : c.at ? (
            <time dateTime={c.at}>
              {c.kind === "web" ? "Retrieved " : c.kind === "document" ? "Imported " : ""}
              {new Date(c.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            </time>
          ) : "Time not recorded"}
        </p>
      </div>
    )
  })
}

const when = (at: string) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

function ResolvedNote({ r }: { r: Resolution }) {
  const who = r.platform ? "Resonata" : editorLabel(r)
  return (
    <p className="flex items-start gap-1.5 text-muted-foreground">
      <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
      <span>
        Marked correct{who ? ` by ${who}` : ""}
        {r.pending ? " · Unsaved" : r.at ? <> · <time dateTime={r.at}>{when(r.at)}</time></> : ""}
      </span>
    </p>
  )
}

function ResolveButton({ onResolve }: { onResolve: () => void }) {
  return (
    <Button type="button" size="sm" variant="outline" className="mt-2 h-7 gap-1 text-xs" onClick={onResolve}>
      <Check className="size-3.5" /> Resolve
    </Button>
  )
}

const FALLBACK_REASON =
  "The sources for this value disagreed, looked out of date or were unclear. Check it against the hotel's own information."

/** Orange flag for values the researcher marked for review. */
export function ReviewMark({ item, onResolve }: { item: object; onResolve?: () => void }) {
  const [open, setOpen] = useState(false)
  if (!needsReview(item)) return null
  const reason = (item as Attribution).review_reason?.trim()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" onClick={e => e.stopPropagation()}
          className="inline-flex items-center gap-1 rounded border border-orange-200 bg-orange-100 px-2 py-0.5 text-[11px] font-semibold text-orange-700 hover:bg-orange-200 focus-visible:ring-2">
          <AlertTriangle className="size-3" /> Needs review
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} onClick={e => e.stopPropagation()}
        className="w-80 max-w-[90vw] text-xs leading-relaxed [overflow-wrap:anywhere]">
        <h4 className="pb-1.5 font-semibold">Why this needs review</h4>
        <p>{reason || FALLBACK_REASON}</p>
        {onResolve && (
          <>
            <p className="mt-2 text-muted-foreground">Edit the value, or resolve if it is already correct.</p>
            <ResolveButton onResolve={() => { onResolve(); setOpen(false) }} />
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function SourceMark({ item, onResolve }: { item: object; onResolve?: () => void }) {
  const { isPlatformAdmin } = useCurrentUser()
  const [mode, setMode] = useState<"closed" | "hover" | "pinned">("closed")
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelClose = () => clearTimeout(timer.current)
  useEffect(() => cancelClose, [])
  const leave = () => {
    cancelClose()
    timer.current = setTimeout(() => setMode(m => m === "hover" ? "closed" : m), 220)
  }
  const current = sources(item)
  const history = (item as Attribution).history ?? []
  const weak = weaklySourced(item)
  const resolution = isResolved(item) ? (item as Attribution).resolved : undefined
  if (!current.length && !history.length && !weak && !resolution) return null
  const labels = [...new Set(current.map(c => sourceLabel(c, isPlatformAdmin)))]
    .sort((a, b) => Number(b === "Web source") - Number(a === "Web source"))
  const summary = labels.length > 1 ? labels.map(l => l === "Web source" ? "Web" : l).join(" + ") : labels[0] ?? "History"
  return (
    <Popover open={mode !== "closed"} onOpenChange={open => setMode(open ? "pinned" : "closed")}>
      <PopoverTrigger asChild>
        <button type="button"
          onClick={e => {
            e.stopPropagation()
            if (mode === "hover") {
              e.preventDefault()
              setMode("pinned")
            }
          }}
          onPointerEnter={e => {
            cancelClose()
            if (e.pointerType === "mouse" && mode === "closed") setMode("hover")
          }}
          onPointerLeave={leave}
          className="inline-flex items-center gap-1 rounded px-1 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2">
          {summary}<Info className="size-3.5 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12}
        onClick={e => e.stopPropagation()} onPointerEnter={cancelClose} onPointerLeave={leave}
        onOpenAutoFocus={e => { if (mode === "hover") e.preventDefault() }}
        onCloseAutoFocus={e => e.preventDefault()}
        className="max-h-[min(65vh,var(--radix-popover-content-available-height))] w-80 max-w-[90vw] overflow-y-auto text-xs leading-relaxed [overflow-wrap:anywhere]">
        <h4 className="pb-2 font-semibold">Current sources</h4>
        {current.length ? <SourceList list={current} admin={isPlatformAdmin} /> : "Source not recorded"}
        {weak && (
          <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900">
            <p className="font-medium">Weakly sourced</p>
            <p>Only found on travel sites or another unofficial source. Check it, then resolve if it is correct.</p>
            {onResolve && <ResolveButton onResolve={onResolve} />}
          </div>
        )}
        {resolution && <div className="mt-3 border-t pt-3"><ResolvedNote r={resolution} /></div>}
        {!!history.length && (
          <details className="mt-3 border-t pt-3">
            <summary className="cursor-pointer font-medium">View history ({history.length})</summary>
            {history.map((revision, i) => (
              <div key={i} className="mt-3 rounded-md bg-muted/50 p-3">
                <p className="mb-2 whitespace-pre-line font-medium">{revision.value || "Cleared"}</p>
                <SourceList list={revision.citations} admin={isPlatformAdmin} />
              </div>
            ))}
          </details>
        )}
      </PopoverContent>
    </Popover>
  )
}

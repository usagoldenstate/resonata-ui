"use client"

import { useEffect, useRef, useState } from "react"
import { ExternalLink, FileText, Globe, Info, Pencil } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useCurrentUser } from "@/lib/current-user-context"
import { safeLink, sourceLabel, sources, type Attribution, type Citation } from "@/lib/kb-sources"

const sites: Record<string, string> = {
  website: "Hotel website", google: "Google Business", tripadvisor: "TripAdvisor", ota: "OTA listing",
}
const icons = { web: Globe, document: FileText, manual: Pencil }

function SourceList({ list, admin }: { list: Citation[]; admin: boolean }) {
  // Combine cells from the same source into one readable block.
  const groups = new Map<string, { source: Citation; lines: string[] }>()
  for (const c of list) {
    const key = JSON.stringify([c.kind, c.ref, c.url, c.site, c.at, c.platform, c.author, c.pending])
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
        {title === "Manual edit" && c.author && <p>{c.author}</p>}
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

export function SourceMark({ item }: { item: object }) {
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
  if (!current.length && !history.length) return null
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

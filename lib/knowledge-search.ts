import type { Section } from "@/components/knowledge-base/knowledge-base-tab"
import { isMissing, needsReview, weaklySourced } from "./kb-sources.ts"

// ─── Knowledge Base Search ───
//
// Flat keyword scan over everything the editor holds: plain fields, catalog
// meta + items, pool cards, and venue cards. Each hit carries the DOM id of
// the row it lives in (`targetId`) so jumping to a result can scroll to and
// flash the exact row, plus the pool/venue id when that row starts collapsed.
export interface SearchHit {
  sectionId: string
  sectionTitle: string
  targetId: string
  label: string
  value: string
  expandKind?: "pool" | "venue"
  expandId?: string
}

function textMatches(q: string, ...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => !!t && t.toLowerCase().includes(q))
}

// Catalog cells can hold real booleans (e.g. dining's "Reservations
// Recommended"), so turn every cell into text before matching or showing it.
function catalogText(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No"
  return String(value ?? "")
}

export function collectHits(sections: Section[], rawQuery: string): SearchHit[] {
  const q = rawQuery.toLowerCase()
  const hits: SearchHit[] = []

  for (const s of sections) {
    const push = (targetId: string, label: string, value: string, extra?: Pick<SearchHit, "expandKind" | "expandId">) =>
      hits.push({ sectionId: s.id, sectionTitle: s.title, targetId, label, value, ...extra })

    // Empty fields still match on their label — searching "pet fee" should
    // surface the field that's waiting to be filled in, not hide it.
    for (const f of s.fields || []) {
      if (textMatches(q, f.label, f.value)) push(`kb-${s.id}-${f.key}`, f.label, f.value)
    }
    for (const m of s.meta || []) {
      if (textMatches(q, m.label, m.value)) push(`kb-${s.id}-meta-${m.key}`, m.label, m.value)
    }

    if (s.type === "catalog") {
      for (const item of s.items || []) {
        for (const col of s.schema || []) {
          const val = catalogText(item[col.key])
          if (val && textMatches(q, col.label, val)) {
            push(`kb-${s.id}-item-${item.id}`, `${item.name || s.itemLabel || "Item"} · ${col.label}`, val)
          }
        }
      }
    }

    if (s.type === "pool") {
      for (const p of s.pools || []) {
        const features = [
          p.heated && "Heated",
          p.hotTub && "Hot Tub / Jacuzzi",
          p.poolsideService && "Poolside Service",
          p.poolBar && "Pool Bar",
          p.cabanas && "Cabanas",
        ]
          .filter(Boolean)
          .join(", ")
        const pairs: [string, string][] = [
          ["Name", p.name],
          ["Type", p.poolType],
          ["Hours & Seasonality", p.hours],
          ["Features", features],
          ["Cabana Surcharge", p.cabanaSurcharge],
          ["Other Pool Info", p.otherInfo],
        ]
        for (const [label, value] of pairs) {
          if (value && textMatches(q, label, value)) {
            push(`kb-${s.id}-pool-${p.id}`, `${p.name || "Untitled Pool"} · ${label}`, value, {
              expandKind: "pool",
              expandId: p.id,
            })
          }
        }
      }
    }

    if (s.type === "venue") {
      for (const v of s.venues || []) {
        const pairs: [string, string][] = [
          ["Venue Name", v.name],
          ["Capacity", v.capacity],
          ["Description", v.description],
        ]
        for (const [label, value] of pairs) {
          if (value && textMatches(q, label, value)) {
            push(`kb-${s.id}-venue-${v.id}`, `${v.name || "Untitled Venue"} · ${label}`, value, {
              expandKind: "venue",
              expandId: v.id,
            })
          }
        }
      }
    }
  }

  return hits
}

// Trim long values to a window around the first match so a paragraph-length
// description doesn't blow out the result row.
export function makeSnippet(text: string, query: string, radius = 70): string {
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx < 0 || text.length <= radius * 2) return text
  const start = Math.max(0, idx - radius)
  const end = Math.min(text.length, idx + query.length + radius)
  return (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "")
}

// ─── Attention filters ───
// "Needs review" and "Weakly sourced" cover fields, catalog meta and catalog
// rows (pools and venues carry no researcher confidence). "Missing" covers
// fields and meta, the same set the sidebar counts.
export type AttentionFilter = "review" | "weak" | "missing"

export interface AttentionHit extends SearchHit {
  reason?: string
}

export function collectAttention(sections: Section[], filter: AttentionFilter): AttentionHit[] {
  const test: (item: object) => boolean = filter === "review" ? needsReview
    : filter === "weak" ? weaklySourced : (f) => isMissing(f as { value?: unknown })
  const out: AttentionHit[] = []
  for (const s of sections) {
    const push = (targetId: string, label: string, value: string, reason?: string) =>
      out.push({ sectionId: s.id, sectionTitle: s.title, targetId, label, value, reason })
    for (const f of s.fields || []) {
      if (test(f)) push(`kb-${s.id}-${f.key}`, f.label, f.value, f.review_reason)
    }
    for (const m of s.meta || []) {
      if (test(m)) push(`kb-${s.id}-meta-${m.key}`, m.label, m.value, m.review_reason)
    }
    if (filter === "missing" || s.type !== "catalog") continue
    for (const item of s.items || []) {
      if (!test(item)) continue
      const cells = (s.schema || [])
        .map((col) => [col.label, catalogText(item[col.key])] as const)
        .filter(([, v]) => v.trim())
      push(`kb-${s.id}-item-${item.id}`, String(item.name || s.itemLabel || "Item"),
        cells.map(([label, v]) => `${label}: ${v}`).join(" · "), item.review_reason)
    }
  }
  return out
}

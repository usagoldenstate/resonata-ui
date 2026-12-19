// Merge used when a website re-scan lands on top of the editor's sections.
import { rescan } from "./kb-sources.ts"

import type { ResearchField, ResearchSection } from "./research"

/**
 * Splice a fresh research result into place without losing the operator's
 * work:
 * - A field with `edited: true` (typed by hand or accepted from a document)
 *   overrides the matching field (by section.id + field.key) in `fresh`, with
 *   confidence forced to "confirmed". If the fresh result dropped the field
 *   (or its whole section) it is added back.
 * - Custom sections the fresh result doesn't return are kept as they are.
 * - Keep edited rows by name or stable id. Fresh rows and fields retain
 *   previous revisions when the value changes.
 */
export function preserveEdits(
  fresh: ResearchSection[],
  existing: ResearchSection[],
): ResearchSection[] {
  const freshIds = new Set(fresh.map((s) => s.id))
  const out = fresh.map((sec) => {
    const old = existing.find((s) => s.id === sec.id)
    return old ? mergeSection(sec, old) : sec
  })
  for (const old of existing) {
    if (freshIds.has(old.id)) continue
    if (old.custom) {
      out.push(old)
      continue
    }
    const kept = keepOnlyOperatorWork(old)
    if (kept) out.push(kept)
  }
  return out
}

type Row = { edited?: boolean; id?: string; name?: unknown; src?: string | null }

const rowName = (row: Row, key = "name") =>
  String((row as Record<string, unknown>)[key] ?? "").trim().toLowerCase()

function mergeFields(
  freshList: ResearchField[] | undefined,
  oldList: ResearchField[] | undefined,
): ResearchField[] | undefined {
  if (!oldList?.length) return freshList
  const edits = oldList.filter((f) => f.edited)
  const list = freshList ?? []
  const merged = list.map((f) => {
    const old = oldList?.find((x) => x.key === f.key)
    if (!old?.edited) return rescan(old, f)
    return { ...old, confidence: old.value ? "confirmed" as const : "missing" as const }
  })
  const missing = edits.filter((e) => !list.some((f) => f.key === e.key))
  return [...merged, ...missing]
}

function mergeRows<T extends Row>(
  freshRows: T[] | undefined,
  oldRows: T[] | undefined,
  nameKey = "name",
): T[] | undefined {
  if (!oldRows?.length) return freshRows
  const protectedRows = oldRows.filter(r => r.edited || r.src === "document" || r.src === "manual")
  const rows = (freshRows ?? []).map(row => {
    const name = rowName(row, nameKey)
    const old = oldRows.find(r => name && rowName(r, nameKey) === name)
      ?? oldRows.find(r => row.id && r.id === row.id)
    return rescan(old, row)
  })
  for (const saved of protectedRows) {
    const name = rowName(saved, nameKey)
    const at = rows.findIndex(r => (name && rowName(r, nameKey) === name) || (saved.id && r.id === saved.id))
    if (at >= 0) rows[at] = saved
    else rows.push(saved)
  }
  return rows
}

function mergeSection(fresh: ResearchSection, old: ResearchSection): ResearchSection {
  const nameKey = (fresh.schema ?? old.schema)?.[0]?.key ?? "name"
  return {
    ...fresh,
    fields: mergeFields(fresh.fields, old.fields),
    meta: mergeFields(fresh.meta, old.meta),
    items: mergeRows(fresh.items, old.items, nameKey),
    pools: mergeRows(fresh.pools, old.pools),
    venues: mergeRows(fresh.venues, old.venues),
  }
}

// A built-in section the fresh result left out: keep just what the operator
// put there (edited fields and document rows), or nothing if there's none.
function keepOnlyOperatorWork(old: ResearchSection): ResearchSection | null {
  const kept = mergeSection(
    {
      ...old,
      fields: old.fields && [],
      meta: old.meta && [],
      items: old.items && [],
      pools: old.pools && [],
      venues: old.venues && [],
    },
    old,
  )
  const hasWork = [kept.fields, kept.meta, kept.items, kept.pools, kept.venues].some(
    (list) => (list?.length ?? 0) > 0,
  )
  return hasWork ? kept : null
}

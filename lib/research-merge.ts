// Merge used when a website re-scan lands on top of the editor's sections.
// Kept free of runtime imports so node tests can load it directly.

import type { ResearchField, ResearchSection } from "./research"

/**
 * Splice a fresh research result into place without losing the operator's
 * work:
 * - A field with `edited: true` (typed by hand or accepted from a document)
 *   overrides the matching field (by section.id + field.key) in `fresh`, with
 *   confidence forced to "confirmed". If the fresh result dropped the field
 *   (or its whole section) it is added back.
 * - Custom sections the fresh result doesn't return are kept as they are.
 * - Catalog items, pools and venues accepted from a document (`src:
 *   "document"`) replace the same-named fresh row, or are appended. Other
 *   rows are replaced wholesale by the fresh result, as before.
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

type Row = { name?: unknown; src?: string | null }

const rowName = (row: Row, key = "name") =>
  String((row as Record<string, unknown>)[key] ?? "").trim().toLowerCase()

function mergeFields(
  freshList: ResearchField[] | undefined,
  oldList: ResearchField[] | undefined,
): ResearchField[] | undefined {
  const edits = (oldList ?? []).filter((f) => f.edited)
  if (edits.length === 0) return freshList
  const list = freshList ?? []
  const merged = list.map((f) => {
    const e = edits.find((x) => x.key === f.key)
    if (!e) return f
    return {
      ...f,
      value: e.value,
      confidence: "confirmed" as const,
      edited: true,
      source: e.source ?? f.source,
      sourceRef: e.sourceRef,
    }
  })
  const missing = edits.filter((e) => !list.some((f) => f.key === e.key))
  return [...merged, ...missing.map((e) => ({ ...e, confidence: "confirmed" as const }))]
}

function mergeRows<T extends Row>(
  freshRows: T[] | undefined,
  oldRows: T[] | undefined,
  nameKey = "name",
): T[] | undefined {
  const docRows = (oldRows ?? []).filter((r) => r.src === "document")
  if (docRows.length === 0) return freshRows
  const rows = [...(freshRows ?? [])]
  for (const doc of docRows) {
    const name = rowName(doc, nameKey)
    const at = name ? rows.findIndex((r) => rowName(r, nameKey) === name) : -1
    if (at >= 0) rows[at] = doc
    else rows.push(doc)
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

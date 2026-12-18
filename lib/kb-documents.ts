// "Add from document": compare facts read from uploaded files with the
// editor's current sections (unsaved edits included) and merge the ones the
// operator accepts. Pure, with type-only imports, so node tests can load it.
//
// Backend shapes: schemas/kb_documents.py.

import type {
  ResearchCatalogItem,
  ResearchField,
  ResearchPoolCard,
  ResearchSection,
  ResearchVenueCard,
} from "./research"

export type DocumentProposal = {
  section_id: string
  field: { key: string | null; label: string; value: string; in_meta: boolean } | null
  row: { name: string; values: Record<string, string | boolean> } | null
  page: number | null
  heading: string | null
  quote: string
  quote_verified: boolean | null
  audience: "guest" | "internal"
  internal_reason: string | null
}

export type DocumentExtractResult = {
  document_name: string
  document_type: "pdf" | "docx"
  page_count: number | null
  proposals: DocumentProposal[]
  warnings: string[]
}

export type CellValue = string | boolean
export type ReviewStatus = "new" | "conflict" | "same"

// One reading of a value, with where it came from.
export type Candidate = {
  value: CellValue
  fileName: string
  location: string | null // "p. 4" or "“Pool hours”"
  quote: string
  quoteVerified: boolean | null
  internalReason: string | null
}

export type FieldItem = {
  kind: "field"
  id: string
  sectionId: string
  fieldKey: string | null // null: a new field called `label`
  label: string
  inMeta: boolean
  current: string
  status: ReviewStatus
  internal: boolean
  candidates: Candidate[] // distinct values; more than one = alternatives
}

export type RowCell = {
  column: string
  label: string
  type: "text" | "boolean" | "poolType"
  current: CellValue | null
  status: ReviewStatus
  candidates: Candidate[]
}

export type RowItem = {
  kind: "row"
  id: string
  sectionId: string
  name: string
  existingId: string | null
  status: ReviewStatus
  internal: boolean
  cells: RowCell[]
  sources: Candidate[] // one per proposal, for file/location/quote
}

export type ReviewItem = FieldItem | RowItem

export type Choice = "keep" | "replace" | "append"

export type FieldDecision = { selected: boolean; mode: Choice; value: string; pick: number }
export type RowDecision = {
  selected: boolean
  name: string
  cells: Record<string, { mode: Choice; value: CellValue; pick: number }>
}
export type Decision = FieldDecision | RowDecision

export type FileResult = { fileName: string; result: DocumentExtractResult }

const POOL_COLUMNS: Record<string, { label: string; type: RowCell["type"] }> = {
  poolType: { label: "Type", type: "poolType" },
  heated: { label: "Heated", type: "boolean" },
  hours: { label: "Hours", type: "text" },
  hotTub: { label: "Hot tub", type: "boolean" },
  poolsideService: { label: "Poolside service", type: "boolean" },
  poolBar: { label: "Pool bar", type: "boolean" },
  cabanas: { label: "Cabanas", type: "boolean" },
  cabanaSurcharge: { label: "Cabana surcharge", type: "text" },
  otherInfo: { label: "Other info", type: "text" },
}
const VENUE_COLUMNS: Record<string, { label: string; type: RowCell["type"] }> = {
  capacity: { label: "Capacity", type: "text" },
  description: { label: "Description", type: "text" },
}

export function normalizeValue(v: CellValue | null | undefined): string {
  if (typeof v === "boolean") return v ? "yes" : "no"
  return (v ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.;,]+$/, "")
}

export function formatLocation(p: Pick<DocumentProposal, "page" | "heading">): string | null {
  if (p.page != null) return `p. ${p.page}`
  if (p.heading) return `“${p.heading}”`
  return null
}

export function sourceRefOf(c: Candidate): string {
  return c.location ? `${c.fileName}, ${c.location}` : c.fileName
}

function columnsOf(section: ResearchSection): Record<string, { label: string; type: RowCell["type"] }> {
  if (section.type === "pool") return POOL_COLUMNS
  if (section.type === "venue") return VENUE_COLUMNS
  const out: Record<string, { label: string; type: RowCell["type"] }> = {}
  for (const col of (section.schema ?? []).slice(1)) {
    out[col.key] = { label: col.label, type: col.type === "boolean" ? "boolean" : "text" }
  }
  return out
}

function nameKeyOf(section: ResearchSection): string {
  return section.type === "catalog" ? section.schema?.[0]?.key ?? "name" : "name"
}

type AnyRow = Record<string, unknown> & { id: string }

function rowsOf(section: ResearchSection): AnyRow[] {
  if (section.type === "pool") return (section.pools ?? []) as unknown as AnyRow[]
  if (section.type === "venue") return (section.venues ?? []) as unknown as AnyRow[]
  return (section.items ?? []) as unknown as AnyRow[]
}

function isEmptyCell(v: unknown): boolean {
  return v == null || v === false || (typeof v === "string" && v.trim() === "")
}

function cellStatus(current: CellValue | null, candidates: Candidate[]): ReviewStatus {
  const differs = candidates.filter((c) => normalizeValue(c.value) !== normalizeValue(current))
  if (differs.length === 0) return "same"
  // Unset pool flags default to false, so a "yes" fills them in.
  return isEmptyCell(current) ? "new" : "conflict"
}

function addCandidate(list: Candidate[], c: Candidate): void {
  if (!list.some((x) => normalizeValue(x.value) === normalizeValue(c.value))) list.push(c)
}

// Identifies the same fact (target and value) across parts and files.
function factKey(p: DocumentProposal): string {
  if (p.field) {
    return JSON.stringify([p.section_id, p.field.key ?? normalizeValue(p.field.label), normalizeValue(p.field.value)])
  }
  const cells = Object.entries(p.row?.values ?? {})
    .map(([k, v]) => [k, normalizeValue(v)])
    .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([p.section_id, normalizeValue(p.row?.name), cells])
}

/**
 * Turn every file's proposals into review items, compared with `sections`
 * as they are now. Proposals for the same target are merged into one item;
 * differing values become alternatives. Guest and internal proposals never
 * share an item, and a fact marked internal anywhere is internal everywhere.
 */
export function buildReviewItems(files: FileResult[], sections: ResearchSection[]): ReviewItem[] {
  const fields = new Map<string, FieldItem>()
  const rows = new Map<string, RowItem>()
  const rowCells = new Map<string, Map<string, Candidate[]>>() // item id -> column -> readings
  const order: string[] = []
  const internalFacts = new Set(
    files.flatMap(({ result }) => result.proposals.filter((p) => p.audience !== "guest").map(factKey)),
  )

  for (const { fileName, result } of files) {
    for (const p of result.proposals) {
      const section = sections.find((s) => s.id === p.section_id)
      if (!section) continue
      const internal = p.audience !== "guest" || internalFacts.has(factKey(p))
      const base = {
        fileName,
        location: formatLocation(p),
        quote: p.quote,
        quoteVerified: p.quote_verified,
        internalReason: internal ? p.internal_reason ?? null : null,
      }

      if (p.field) {
        const f = p.field
        const value = f.value.trim()
        if (!value) continue
        const id = `${internal ? "i" : "g"}|${section.id}|${f.key ?? "new:" + normalizeValue(f.label)}`
        let item = fields.get(id)
        if (!item) {
          const existing = f.key
            ? [...(section.fields ?? []), ...(section.meta ?? [])].find((x) => x.key === f.key)
            : undefined
          item = {
            kind: "field",
            id,
            sectionId: section.id,
            fieldKey: existing ? existing.key : null,
            label: existing?.label ?? f.label,
            inMeta: existing ? (section.meta ?? []).includes(existing) : f.in_meta || section.type === "catalog",
            current: (existing?.value ?? "").trim(),
            status: "new",
            internal,
            candidates: [],
          }
          fields.set(id, item)
          order.push(id)
        }
        addCandidate(item.candidates, { ...base, value })
      } else if (p.row) {
        const name = p.row.name.trim()
        if (!name) continue
        const id = `${internal ? "i" : "g"}|${section.id}|row:${normalizeValue(name)}`
        let item = rows.get(id)
        if (!item) {
          const nameKey = nameKeyOf(section)
          const match = rowsOf(section).find((r) => normalizeValue(String(r[nameKey] ?? "")) === normalizeValue(name))
          item = {
            kind: "row",
            id,
            sectionId: section.id,
            name: match ? String(match[nameKey]) : name,
            existingId: match?.id ?? null,
            status: "new",
            internal,
            cells: [],
            sources: [],
          }
          rows.set(id, item)
          rowCells.set(id, new Map())
          order.push(id)
        }
        item.sources.push({ ...base, value: name })
        const columns = columnsOf(section)
        const cells = rowCells.get(id)!
        for (const [col, v] of Object.entries(p.row.values)) {
          if (!columns[col]) continue
          if (typeof v === "string" && !v.trim()) continue
          const list = cells.get(col) ?? []
          addCandidate(list, { ...base, value: v })
          cells.set(col, list)
        }
      }
    }
  }

  // Statuses, once every proposal is in.
  for (const item of fields.values()) {
    const differs = item.candidates.filter((c) => normalizeValue(c.value) !== normalizeValue(item.current))
    if (!item.current) item.status = "new"
    else if (differs.length === 0) item.status = "same"
    else {
      item.status = "conflict"
      item.candidates = differs
    }
  }
  for (const item of rows.values()) {
    const section = sections.find((s) => s.id === item.sectionId)!
    const columns = columnsOf(section)
    const existing = item.existingId ? rowsOf(section).find((r) => r.id === item.existingId) : undefined
    for (const [col, meta] of Object.entries(columns)) {
      const candidates = rowCells.get(item.id)!.get(col)
      if (!candidates) continue
      const current = existing ? ((existing[col] as CellValue | undefined) ?? null) : null
      const status = existing ? cellStatus(current, candidates) : "new"
      item.cells.push({
        column: col,
        label: meta.label,
        type: meta.type,
        current,
        status,
        candidates: status === "conflict"
          ? candidates.filter((c) => normalizeValue(c.value) !== normalizeValue(current))
          : candidates,
      })
    }
    item.status = !existing
      ? "new"
      : item.cells.some((c) => c.status === "conflict")
        ? "conflict"
        : item.cells.some((c) => c.status === "new")
          ? "new"
          : "same"
  }

  const all = new Map<string, ReviewItem>([...fields, ...rows])
  const sectionOrder = new Map(sections.map((s, i) => [s.id, i]))
  return order
    .map((id) => all.get(id)!)
    .sort((a, b) => (sectionOrder.get(a.sectionId) ?? 0) - (sectionOrder.get(b.sectionId) ?? 0))
}

export function defaultDecision(item: ReviewItem): Decision {
  if (item.kind === "field") {
    return {
      selected: false,
      mode: item.status === "conflict" ? "keep" : "replace",
      value: String(item.candidates[0]?.value ?? ""),
      pick: 0,
    }
  }
  const cells: RowDecision["cells"] = {}
  for (const cell of item.cells) {
    if (cell.status === "same") continue
    cells[cell.column] = {
      mode: cell.status === "conflict" ? "keep" : "replace",
      value: cell.candidates[0].value,
      pick: 0,
    }
  }
  return { selected: false, name: item.name, cells }
}

function allCandidates(item: ReviewItem): Candidate[] {
  return item.kind === "field" ? item.candidates : [...item.sources, ...item.cells.flatMap((c) => c.candidates)]
}

/** Safe to accept in bulk: new, guest-facing, one reading, quote found or uncheckable. */
export function isBulkSelectable(item: ReviewItem): boolean {
  if (item.internal || item.status !== "new") return false
  if (allCandidates(item).some((c) => c.quoteVerified === false)) return false
  if (item.kind === "field") return item.candidates.length === 1
  return item.cells.every((c) => c.candidates.length === 1)
}

/** Whether accepting this item would change anything. */
export function willChange(item: ReviewItem, d: Decision): boolean {
  if (item.kind === "field") {
    const fd = d as FieldDecision
    return fd.selected && fd.mode !== "keep" && fd.value.trim() !== ""
  }
  const rd = d as RowDecision
  if (!rd.selected) return false
  if (!item.existingId) return rd.name.trim() !== ""
  return Object.values(rd.cells).some((c) => c.mode !== "keep")
}

export function joinValues(current: string, added: string): string {
  const c = current.trim()
  if (!c) return added
  return /[.!?;:]$/.test(c) ? `${c} ${added}` : `${c}; ${added}`
}

function mergedCell(mode: Choice, current: unknown, value: CellValue): CellValue {
  if (mode === "append" && typeof value === "string" && typeof current === "string" && current.trim()) {
    return joinValues(current, value)
  }
  return value
}

function isBlankRow(row: AnyRow, nameKey: string, columns: string[]): boolean {
  return [nameKey, ...columns].every((k) => isEmptyCell(row[k]))
}

/**
 * Apply the accepted items to a copy of `sections`. Accepted fields become
 * confirmed, edited, source "document" with a `sourceRef`; rows get `src:
 * "document"` and `srcRef`. Returns the new sections and how many items
 * changed something.
 */
export function applyDecisions(
  sections: ResearchSection[],
  items: ReviewItem[],
  decisions: Record<string, Decision>,
  newId: () => string = defaultIdMaker(),
): { sections: ResearchSection[]; applied: number } {
  let next = sections
  let applied = 0
  const update = (sectionId: string, fn: (s: ResearchSection) => ResearchSection) => {
    next = next.map((s) => (s.id === sectionId ? fn(s) : s))
  }

  for (const item of items) {
    const d = decisions[item.id]
    if (!d || !willChange(item, d)) continue

    if (item.kind === "field") {
      const fd = d as FieldDecision
      const picked = item.candidates[fd.pick] ?? item.candidates[0]
      const props = {
        confidence: "confirmed" as const,
        edited: true,
        source: "document",
        sourceRef: sourceRefOf(picked),
      }
      update(item.sectionId, (s) => {
        const metaList = item.inMeta || (s.type === "catalog" && !s.fields)
        const key: "meta" | "fields" = metaList ? "meta" : "fields"
        const list = s[key] ?? []
        if (item.fieldKey && list.some((f) => f.key === item.fieldKey)) {
          return {
            ...s,
            [key]: list.map((f) =>
              f.key === item.fieldKey
                ? { ...f, ...props, value: fd.mode === "append" ? joinValues(f.value, fd.value.trim()) : fd.value.trim() }
                : f,
            ),
          }
        }
        const field: ResearchField = {
          key: `${s.id}_doc_${newId()}`,
          label: item.label,
          value: fd.value.trim(),
          critical: false,
          custom: true,
          ...props,
        }
        return { ...s, [key]: [...list, field] }
      })
      applied++
      continue
    }

    const rd = d as RowDecision
    const srcRef = sourceRefOf(item.sources[0])
    update(item.sectionId, (s) => {
      const nameKey = nameKeyOf(s)
      const columns = Object.keys(columnsOf(s))
      const rows = rowsOf(s)
      const cells: Record<string, CellValue> = {}
      let at = item.existingId ? rows.findIndex((r) => r.id === item.existingId) : -1
      for (const [col, c] of Object.entries(rd.cells)) {
        if (c.mode === "keep") continue
        cells[col] = mergedCell(c.mode, at >= 0 ? rows[at][col] : undefined, c.value)
      }
      const marks = { conf: "confirmed", src: "document", srcRef }
      let nextRows: AnyRow[]
      if (at >= 0) {
        nextRows = rows.map((r, i) => (i === at ? { ...r, ...cells, ...marks } : r))
      } else {
        // A new hotel's pool/venue list starts with one blank card: fill it.
        at = s.type === "catalog" ? -1 : rows.findIndex((r) => isBlankRow(r, nameKey, columns))
        const fresh = at >= 0 ? rows[at] : newRow(s, newId())
        const row = { ...fresh, ...cells, [nameKey]: rd.name.trim(), ...marks }
        nextRows = at >= 0 ? rows.map((r, i) => (i === at ? row : r)) : [...rows, row]
      }
      if (s.type === "pool") return { ...s, pools: nextRows as unknown as ResearchPoolCard[] }
      if (s.type === "venue") return { ...s, venues: nextRows as unknown as ResearchVenueCard[] }
      return { ...s, items: nextRows as unknown as ResearchCatalogItem[] }
    })
    applied++
  }
  return { sections: next, applied }
}

function newRow(section: ResearchSection, id: string): AnyRow {
  if (section.type === "pool") {
    return {
      id: `pool_doc_${id}`, name: "", poolType: "", heated: false, hours: "", hotTub: false,
      poolsideService: false, poolBar: false, cabanas: false, cabanaSurcharge: "", otherInfo: "",
    }
  }
  if (section.type === "venue") return { id: `venue_doc_${id}`, name: "", capacity: "", description: "" }
  const row: AnyRow = { id: `item_doc_${id}` }
  // Yes/no columns stay blank too: "no" would be read to callers as a fact.
  for (const col of section.schema ?? []) row[col.key] = ""
  return row
}

function defaultIdMaker(): () => string {
  const stamp = Date.now()
  let n = 0
  return () => `${stamp}_${n++}`
}

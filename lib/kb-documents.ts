// "Add from document": compare facts read from uploaded files with the
// editor's current sections (unsaved edits included) and merge the ones the
// operator accepts. Pure, so node tests can load it.
//
// Backend shapes: schemas/kb_documents.py.

import { contribute, documentSource, type Citation } from "./kb-sources.ts"
import type {
  ResearchCatalogItem,
  ResearchField,
  ResearchPoolCard,
  ResearchSection,
  ResearchVenueCard,
} from "./research"

export type DocumentProposal = {
  subject?: string | null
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
  citations?: Candidate[]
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
  subject?: string
  additive?: boolean
  scopeNote?: string
  matchedLabel?: string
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
    .replace(/(\$\d+)\.00\b/g, "$1")
    .replace(/\b(\d{1,2})(?::00)?\s*([ap])\.?m\b\.?/g, "$1$2m")
    .replace(/([ap]m)\s*(?:to|[-–—])\s*(?=\d)/g, "$1–")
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
  return [...new Set([c, ...(c.citations ?? [])].map((x) => x.location ? `${x.fileName}, ${x.location}` : x.fileName))].join("; ")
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

function cleanText(value: string) {
  return /^[\s.,;…—–-]*$/.test(value) ? "" : value.trim()
}

// A destination can contain multiple independent subjects. Never offer two
// different list entries as competing answers to one question.
const collections = new Set([
  "otherConveniences", "amenitiesDetails", "standard", "selectRooms", "byRequest",
  "walking", "under5mi", "fiveTo25", "regional", "shuttle", "rideshare", "airports",
  "summer", "winter", "yearRound", "adaPublic", "hkExtra", "otherOutdoor", "petRestrictions",
])

function subjectOf(p: DocumentProposal): string | undefined {
  const f = p.field
  if (!f?.key || !collections.has(f.key)) return
  const subject = p.subject?.trim()
  if (subject && normalizeValue(subject) !== normalizeValue(f.label)) return subject
  // Older uploads carry no subject. Keep entries independent even there.
  return f.value.split(/:\s/)[0].trim()
}

function comparable(key: string, raw: string) {
  const v = normalizeValue(raw)
    .replace(/\b(?:complimentary|free of charge|at no charge)\b/g, "free")
    .replace(/\b(?:check|pick)[ -](in|out|up)\b/g, (word) => word.replace(" ", "-"))
    .replace(/\b(?:every day|each day)\b/g, "daily")
  switch (key) {
    case "lateCout":
      return v.replace(/^late check[- ]?out /, "")
    case "earlyCin":
      return v.replace(/^early check[- ]?in /, "")
    case "adaParking":
      return v.replace(/\(wheelchair\) /g, "").replace(/ available$/, "")
    case "smoking":
      return v.replace(/^(?:100% smoke-free property\. smoking is not permitted in guestrooms|smoking is not permitted anywhere on the property)$/, "smoke-free property")
    case "cards":
      return v.replace(/,? and /g, ", ").replace(/ accepted(?=\.|$)/g, "")
    case "petTypes":
      return v.replace(/^cats and dogs\b/, "dogs and cats").replace(/ only welcome\b/, " only")
    default:
      return v
  }
}

// Only compare whole statements, never an arbitrary substring of a policy.
function covered(key: string, current: string, value: string): boolean {
  if (comparable(key, current) === comparable(key, value)) return true
  if (!collections.has(key) && !["cards", "adaParking", "petTypes"].includes(key)) return false
  const parts = (s: string) => s.split(/[;\n]+|\.\s+/).map((x) => comparable(key, x)).filter(Boolean)
  const existing = new Set(parts(current))
  const proposed = parts(value)
  return proposed.length > 0 && proposed.every((v) => existing.has(v))
}

// Match a deposit across sections only if the amount and the complete terms
// occur together. Retain extra inspection conditions in the existing policy.
function depositTerms(text: string) {
  return normalizeValue(text).replace(/^(?:a )?damage deposit(?: of)?[: ]*/, "")
    .replace(/\bis collected\b/g, "collected").replace(/\band refunded\b/g, "refunded")
    .replace(/[,.;](?!\d)/g, "").replace(/check-out/g, "checkout").replace(/\s+/g, " ")
}

function existingMatch(sections: ResearchSection[], item: FieldItem, value: string) {
  const deposit = /damage deposit/i.test(item.label + " " + value)
  for (const section of sections) {
    for (const f of [...(section.fields ?? []), ...(section.meta ?? [])]) {
      if (!f.value) continue
      if (normalizeValue(item.label) === normalizeValue(f.label) && normalizeValue(value) === normalizeValue(f.value)) {
        // Generic labels like “Hours” can legitimately occur in unrelated sections.
        if (section.id === item.sectionId || (!item.fieldKey && item.label.trim().split(/\s+/).length > 1)) return f
      }
      if (!deposit) continue
      for (const sentence of f.value.split(/\.\s+|\n/)) {
        if (!/damage deposit/i.test(sentence)) continue
        const terms = depositTerms(sentence)
        const proposal = depositTerms(value)
        if (!proposal || !/\d/.test(proposal)) continue
        if (terms === proposal || terms === proposal + " subject to property inspection") return f
      }
    }
  }
}

// A repeated late-checkout summary can omit the request instructions. Require
// identical time, price and availability, and reject new restrictions.
function checkoutSummary(value: string) {
  const [policy, instructions, extra] = normalizeValue(value).split(/\.\s+/)
  if (extra) return
  if (instructions && !/^(?:ask (?:at )?(?:the )?front desk(?: on the morning of departure)?|request (?:through|at) (?:the )?front desk|(?:the )?front desk can hold a late check[- ]?out request)$/.test(instructions)) return
  return policy
    .replace(/^(?:late check[- ]?out |(?:the )?front desk can hold a late check[- ]?out request )?until /, "until ")
    .replace(/ is available for /, " for ")
    .replace(/, subject to availability$/, " subject to availability")
    .match(/^until [\d:]+[ap]m for \$[\d.]+ subject to availability$/)?.[0]
}

// A scope qualifier warrants review without claiming two rates or limits disagree.
function scopeNote(item: FieldItem, value: string) {
  const current = normalizeValue(item.current)
  const proposed = normalizeValue(value)
  if (item.fieldKey === "selfPark" && /\bfree\b/.test(current) && /\bfree for registered guests\b/.test(proposed)
      && !current.includes("registered guests")) return "Confirm who qualifies for free parking."
  if (item.fieldKey === "petTypes" && proposed.includes("per room") && !current.includes("per room")
      && comparable("petTypes", current).replace(/ allowed$/, "") === comparable("petTypes", proposed).replace(/ per room$/, "")) {
    return "Confirm whether the pet limit applies per room."
  }
}

function isEmptyCell(value: unknown): boolean {
  return value == null || value === false || (typeof value === "string" && !cleanText(value))
}

function cellStatus(current: CellValue | null, candidates: Candidate[]): ReviewStatus {
  if (candidates.every((c) => normalizeValue(c.value) === normalizeValue(current))) return "same"
  return isEmptyCell(current) ? "new" : "conflict"
}

function addCandidate(list: Candidate[], c: Candidate, key?: string): void {
  const found = list.find((x) => {
    if (normalizeValue(x.value) === normalizeValue(c.value)) return true
    if (key && comparable(key, String(x.value)) === comparable(key, String(c.value))) return true
    if (key !== "lateCout") return false
    const summary = checkoutSummary(String(x.value))
    return summary && summary === checkoutSummary(String(c.value))
  })
  if (!found) {
    list.push(c)
    return
  }
  if (key === "lateCout" && checkoutSummary(String(c.value)) &&
      (/morning of departure/i.test(String(c.value)) ||
       (!/morning of departure/i.test(String(found.value)) && String(c.value).length > String(found.value).length))) {
    const { citations, ...first } = found
    Object.assign(found, c, { citations: [first, ...(citations ?? [])] })
  } else {
    (found.citations ??= []).push(c)
  }
}

export function documentConflict(item: ReviewItem) {
  return item.kind === "field" ? item.candidates.length > 1 : item.cells.some((c) => c.candidates.length > 1)
}

export function needsVerification(item: ReviewItem) {
  if (item.kind === "field" && item.scopeNote) return true
  return allCandidates(item).some((c) => [c, ...(c.citations ?? [])].some((s) => s.quoteVerified !== true))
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
        const subject = subjectOf(p)
        const target = f.key ?? "new:" + normalizeValue(f.label)
        const id = [internal ? "i" : "g", section.id, target, ...(subject ? [encodeURIComponent(normalizeValue(subject))] : [])].join("|")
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
            subject,
            additive: !!subject && !!existing,
            current: cleanText(existing?.value ?? ""),
            status: "new",
            internal,
            candidates: [],
          }
          fields.set(id, item)
          order.push(id)
        }
        addCandidate(item.candidates, { ...base, value }, f.key ?? undefined)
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
    const value = String(item.candidates[0].value)
    const match = !item.internal && item.candidates.length === 1 && existingMatch(sections, item, value)
    if (match) {
      item.status = "same"
      item.current = match.value
      item.matchedLabel = match.label
    } else if (!item.current) item.status = "new"
    else if (item.candidates.length === 1 && covered(item.fieldKey ?? "", item.current, entryText(item, value))) item.status = "same"
    else {
      item.status = "conflict"
      if (item.candidates.length === 1) item.scopeNote = scopeNote(item, value)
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
        candidates,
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
      mode: documentConflict(item) ? "keep" : item.additive ? "append" : item.status === "conflict" ? "keep" : "replace",
      value: String(item.candidates[0]?.value ?? ""),
      pick: 0,
    }
  }
  const cells: RowDecision["cells"] = {}
  for (const cell of item.cells) {
    if (cell.status === "same") continue
    cells[cell.column] = {
      mode: cell.status === "conflict" || cell.candidates.length > 1 ? "keep" : "replace",
      value: cell.candidates[0].value,
      pick: 0,
    }
  }
  return { selected: false, name: item.name, cells }
}

function allCandidates(item: ReviewItem): Candidate[] {
  return item.kind === "field" ? item.candidates : [...item.sources, ...item.cells.flatMap((c) => c.candidates)]
}

/** Safe to accept in bulk: new, guest-facing, one reading, verified sources. */
export function isBulkSelectable(item: ReviewItem): boolean {
  if (item.internal || item.status !== "new" || (item.kind === "field" && item.additive)) return false
  if (needsVerification(item)) return false
  if (item.kind === "field") return item.candidates.length === 1
  return item.cells.every((c) => c.candidates.length === 1)
}

/** Whether accepting this item would change anything. */
export function willChange(item: ReviewItem, d: Decision): boolean {
  if (item.status === "same") return false
  if (item.kind === "field") {
    const fd = d as FieldDecision
    if (!fd.selected || fd.mode === "keep" || !fd.value.trim()) return false
    return normalizeValue(proposedText(item, fd)) !== normalizeValue(item.current)
  }
  const rd = d as RowDecision
  if (!rd.selected) return false
  if (item.cells.some((cell) =>
    cell.candidates.length > 1 && cell.status === "new" && rd.cells[cell.column]?.mode === "keep"
  )) return false
  if (!item.existingId) return rd.name.trim() !== ""
  return Object.values(rd.cells).some((c) => c.mode !== "keep")
}

export function proposedText(item: FieldItem, decision: FieldDecision) {
  const value = decision.value.trim()
  if (decision.mode === "keep") return item.current
  if (!item.additive && decision.mode !== "append") return value
  return joinValues(item.current, entryText(item, value))
}

function entryText(item: FieldItem, value: string) {
  const subject = item.subject
  return subject && !normalizeValue(value).includes(normalizeValue(subject))
    ? subject + ": " + value : value
}

export function joinValues(current: string, added: string): string {
  const c = cleanText(current)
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
      const append = item.additive || fd.mode === "append"
      const value = fd.value.trim()
      const citation = documentSource(append ? entryText(item, value) : value,
        sourceRefOf(picked), value !== String(picked.value).trim())
      const props = {
        confidence: "confirmed" as const,
        edited: true,
        source: citation.kind,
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
                ? {
                    ...f, ...props, ...contribute(f, [citation], append ? [""] : []),
                    sourceRef: (item.additive || fd.mode === "append") && f.sourceRef
                      ? [f.sourceRef, props.sourceRef].join("; ") : props.sourceRef,
                    value: proposedText({ ...item, current: f.value }, fd),
                  }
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
          citations: [citation],
        }
        return { ...s, [key]: [...list, field] }
      })
      applied++
      continue
    }

    const rd = d as RowDecision
    const picked = item.cells.flatMap((cell) => {
      const choice = rd.cells[cell.column]
      return choice && choice.mode !== "keep" ? [sourceRefOf(cell.candidates[choice.pick])] : []
    })
    const srcRef = [...new Set(picked)].join("; ") || sourceRefOf(item.sources[0])
    update(item.sectionId, (s) => {
      const nameKey = nameKeyOf(s)
      const columns = Object.keys(columnsOf(s))
      const rows = rowsOf(s)
      const cells: Record<string, CellValue> = {}
      let at = item.existingId ? rows.findIndex((r) => r.id === item.existingId) : -1
      for (const [col, c] of Object.entries(rd.cells)) {
        if (c.mode === "keep") continue
        const current = at >= 0 ? rows[at][col] : undefined
        const value = mergedCell(c.mode, current, c.value)
        if (value !== current) cells[col] = value
      }
      if (at >= 0 && !Object.keys(cells).length) return s
      const added: Citation[] = []
      const append: string[] = []
      for (const cell of item.cells) {
        const choice = rd.cells[cell.column]
        if (!choice || !Object.hasOwn(cells, cell.column)) continue
        const picked = cell.candidates[choice.pick]
        if (choice.mode === "append") append.push(cell.column)
        added.push(documentSource(String(choice.value), sourceRefOf(picked),
          choice.value !== picked.value, cell.column))
      }
      if (at < 0) {
        added.push(documentSource(rd.name.trim(), sourceRefOf(item.sources[0]),
          rd.name.trim() !== item.name.trim(), nameKey))
      }
      const marks = {
        conf: "confirmed", src: added.every(c => c.kind === "manual") ? "manual" : "document", srcRef,
        ...contribute(at >= 0 ? rows[at] : {}, added, append),
      }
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

export type PreviewGroup = {
  id: string
  title: string
  changes: { label: string; before: string; after: string }[]
}

function previewValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No"
  return typeof value === "string" ? cleanText(value) : ""
}

// Compare the actual editor snapshots, so multiple additions to one field
// produce one final value and unselected columns never appear in the diff.
export function previewChanges(before: ResearchSection[], after: ResearchSection[]): PreviewGroup[] {
  const groups: PreviewGroup[] = []
  for (const section of after) {
    const previous = before.find((s) => s.id === section.id)
    if (!previous || previous === section) continue
    const changes: PreviewGroup["changes"] = []
    for (const list of ["fields", "meta"] as const) {
      for (const field of section[list] ?? []) {
        const old = previous[list]?.find((f) => f.key === field.key)
        if (old === field || old?.value === field.value) continue
        changes.push({ label: field.label, before: previewValue(old?.value), after: field.value })
      }
    }

    const nameKey = nameKeyOf(section)
    const columns = Object.entries(columnsOf(section))
    const previousRows = new Map(rowsOf(previous).map((row) => [row.id, row]))
    for (const row of rowsOf(section)) {
      const old = previousRows.get(row.id)
      if (old === row) continue
      const name = previewValue(row[nameKey])
      const isNew = !old || isBlankRow(old, nameKey, columns.map(([key]) => key))
      const details: string[] = []
      for (const [key, column] of columns) {
        const value = previewValue(row[key])
        if (isNew) {
          // New pool cards initialize every unmentioned toggle to false.
          if (value && !(section.type === "pool" && row[key] === false)) {
            details.push(column.label + " · " + value)
          }
        } else if (old[key] !== row[key]) {
          changes.push({ label: name + " · " + column.label, before: previewValue(old[key]), after: value })
        }
      }
      if (isNew) changes.push({ label: name, before: "", after: details.join("\n") || name })
    }
    if (changes.length) groups.push({ id: section.id, title: section.title, changes })
  }
  return groups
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

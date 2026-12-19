// Current contributions are independent from the last three superseded values.
// Row contributions carry column keys so editing hours preserves e.g. a web name.
export type Citation = {
  kind: "web" | "document" | "manual"
  text: string
  column?: string
  ref?: string
  site?: string
  url?: string
  title?: string
  excerpt?: string
  at?: string
  author?: string
  platform?: boolean
  pending?: boolean
  legacy?: boolean
}

export function safeLink(url?: string) {
  if (!url) return
  try {
    const parsed = new URL(url)
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password) return url
  } catch { /* Older or imported entries can lack a usable URL. */ }
}

export function sourceLabel(c: Citation, admin: boolean) {
  if (c.kind === "web") return "Web source"
  if (c.kind === "document") return "Document"
  return c.platform || (c.pending && admin) ? "Resonata edited" : "Manual edit"
}

// Matches HISTORY_LIMIT in the backend's services/knowledge_sources.py.
export const HISTORY_LIMIT = 3

type Revision = { value: string; citations: Citation[] }
export type Attribution = {
  citations?: Citation[]
  history?: Revision[]
  web?: { url: string; title?: string; excerpt?: string; at: string } | null
  source_url?: string | null
  edited?: boolean
}

const metadata = new Set(["id", "conf", "src", "srcRef", "source_url", "web", "edited", "history", "citations"])
const cells = (item: object) => Object.entries(item)
  .filter(([key, value]) => !metadata.has(key) &&
    (typeof value === "boolean" || (typeof value === "string" && value.trim())))
  .sort(([a], [b]) => a.localeCompare(b))

export function displayValue(item: object): string {
  return "id" in item
    ? cells(item).map(([key, value]) => key + ": " + value).join("\n")
    : String((item as { value?: string }).value ?? "")
}

export function sources(item: object): Citation[] {
  const row = item as Attribution & Record<string, unknown>
  if (Array.isArray(row.citations)) return row.citations
  const field = !("id" in item)
  const label = field ? row.source : row.src
  const ref = field ? row.sourceRef : row.srcRef
  if (!label && !row.web && !row.edited) return []
  const base: Omit<Citation, "text"> = label === "document"
    ? { kind: "document", ref: String(ref || "") }
    : label === "manual" || (!label && row.edited)
      ? { kind: "manual", legacy: true }
      : { kind: "web", site: String(label || "web"), ...row.web }
  return field ? [{ ...base, text: displayValue(item) }]
    : cells(item).map(([column, value]) => ({ ...base, column, text: String(value) }))
}

function revisions(before: object): Revision[] {
  const value = displayValue(before)
  const previous = (before as Attribution).history ?? []
  if (!value && !previous.length) return []
  return [{ value, citations: sources(before) }, ...previous].slice(0, HISTORY_LIMIT)
}

export function rescan<T extends object>(before: T | undefined, fresh: T): T {
  if (!before) return fresh
  const old = before as Attribution
  if (displayValue(before) === displayValue(fresh)) {
    const evidence = !(fresh as Attribution).web && old.web
      ? { web: old.web, source_url: old.web.url } : {}
    return { ...fresh, ...evidence, history: old.history }
  }
  return { ...fresh, history: revisions(before) }
}

export function documentSource(text: string, ref: string, changed: boolean, column?: string): Citation {
  return { kind: changed ? "manual" : "document", text, ref, column, pending: true }
}

export function contribute(before: object, added: Citation[], append: string[] = []): Attribution {
  const existing = sources(before)
  const kept = existing.filter(c => append.includes(c.column ?? "") ||
    !added.some(a => a.column === c.column))
  // Inputs update on each keystroke. An unsaved manual draft is one revision.
  const typing = added.every(c => c.kind === "manual" && !c.ref) &&
    existing.some(c => c.pending && c.kind === "manual" && !c.ref)
  return {
    edited: true, web: undefined, source_url: undefined,
    citations: [...added, ...kept],
    history: typing ? (before as Attribution).history : revisions(before),
  }
}

export function manualField<T extends { value: string }>(field: T, value: string): T {
  if (field.value === value) return field
  return {
    ...field, value, confidence: value ? "confirmed" : "missing",
    source: "manual", sourceRef: undefined,
    ...contribute(field, [{ kind: "manual", text: value, pending: true }]),
  }
}

export function manualRow<T extends object>(row: T, updates: Partial<T>): T {
  const edits = Object.entries(updates)
    .filter(([key, value]) => value !== row[key as keyof T])
    .map(([column, value]): Citation => ({ kind: "manual", column, text: String(value), pending: true }))
  if (!edits.length) return row
  return { ...row, ...updates, src: "manual", srcRef: undefined, ...contribute(row, edits) }
}

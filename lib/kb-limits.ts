import type { ResearchSection } from "./research"

const configured = Number(process.env.NEXT_PUBLIC_KB_SAVE_BYTES)
export const KB_SAVE_BYTES = Number.isSafeInteger(configured) && configured >= 1024
  ? configured : 5 * 1024 * 1024

// Match the actual UTF-8 JSON sent by api(), including the request envelope.
export function checkKnowledgeWrite(method: string, path: string, json: string) {
  const save = method === "PUT" && /^\/api\/v1\/admin\/hotels\/[^/]+\/knowledge$/.test(path)
  const importing = method === "POST" && /^\/api\/v1\/admin\/hotels\/[^/]+\/knowledge\/import$/.test(path)
  if (!save && !importing) return
  if (new TextEncoder().encode(json).byteLength <= KB_SAVE_BYTES) return
  const limit = (KB_SAVE_BYTES / 1048576).toLocaleString(undefined, { maximumSignificantDigits: 4 })
  throw new Error(importing
    ? `This import exceeds the ${limit} MiB limit. Choose a smaller export. Nothing was changed.`
    : `The knowledge base exceeds the ${limit} MiB save limit. Your edits are still here. Shorten long entries or remove duplicates and save again.`)
}

// Extraction matches fields by key/label and rows by name. Avoid attaching
// the entire saved KB (including revision history) to every multipart upload.
export function documentTemplate(sections: ResearchSection[]) {
  return sections.map(({ id, title, type, fields, meta, schema, items, pools, venues }) => {
    const nameKey = schema?.[0]?.key ?? "name"
    return {
      id, title, type, schema,
      fields: fields?.map(({ key, label }) => ({ key, label })),
      meta: meta?.map(({ key, label }) => ({ key, label })),
      items: items?.map(row => ({ id: row.id, [nameKey]: row[nameKey] })),
      pools: pools?.map(({ id, name }) => ({ id, name })),
      venues: venues?.map(({ id, name }) => ({ id, name })),
    }
  })
}

"use client"

// Upload one PDF/DOCX to the backend and read the extraction stream
// (POST /api/v1/admin/hotels/{id}/knowledge/documents/extract). Events:
// `progress` {done, total}, then one `result` or `error` {message}.

import { documentTemplate } from "./kb-limits"
import { apiStreamForm } from "./api"
import { ApiError, describeApiError, isAbortError } from "./api-error"
import type { DocumentExtractResult } from "./kb-documents"
import type { ResearchSection } from "./research"
import { readSseEvents } from "./sse"

// The backend's body cap is 32 MiB including the section template.
export const MAX_DOCUMENT_BYTES = 30 * 1024 * 1024

/** A message for a file that shouldn't be uploaded, or null if it's fine. */
export function checkDocumentFile(file: File): string | null {
  const name = file.name.toLowerCase()
  if (name.endsWith(".doc")) return "This is an older Word file. Save it as .docx or PDF first."
  if (!name.endsWith(".pdf") && !name.endsWith(".docx")) return "Only PDF and Word (.docx) files can be read."
  if (file.size === 0) return "This file is empty."
  if (file.size > MAX_DOCUMENT_BYTES) return "This file is larger than 30 MB. Split it into smaller files."
  return null
}

export async function extractDocument(
  hotelId: string,
  file: File,
  sections: ResearchSection[],
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<DocumentExtractResult> {
  const form = new FormData()
  form.append("file", file, file.name)
  form.append("section_template", JSON.stringify(documentTemplate(sections)))
  let res: Response
  try {
    res = await apiStreamForm(
      `/api/v1/admin/hotels/${encodeURIComponent(hotelId)}/knowledge/documents/extract`,
      { form, signal },
    )
  } catch (e) {
    throw new Error(uploadErrorMessage(e), { cause: e })
  }
  for await (const { event, data } of readSseEvents(res)) {
    if (event === "progress") {
      const p = data as { done: number; total: number }
      onProgress(p.done, p.total)
    } else if (event === "result") {
      return data as DocumentExtractResult
    } else if (event === "error") {
      throw new Error((data as { message?: string }).message || "This document couldn't be read.")
    }
  }
  throw new Error("The connection was lost before the document was read. Try again.")
}

// Local wrapper: uploads word a 413, a 429 and a failed connection their own way.
function uploadErrorMessage(e: unknown): string {
  if (isAbortError(e)) throw e
  if (e instanceof ApiError) {
    if (e.status === 413) return "This file is too large to upload."
    if (e.status === 429) return "Too many uploads at once. Wait a minute and try again."
    return describeApiError(
      e,
      e.status === 404 ? "This hotel couldn't be found." : `Upload failed (${e.status}).`,
    )
  }
  return "Upload failed. Check your connection and try again."
}

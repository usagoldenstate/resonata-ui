// What a failed request looks like, and the one place that turns it into text
// for the user. Kept free of other imports so Node's test runner can load it.

export class ApiError extends Error {
  readonly status: number
  // For debugging only: it names an internal path, so never show it.
  readonly url: string
  readonly body?: unknown

  constructor(status: number, url: string, message: string, body?: unknown) {
    super(message)
    this.status = status
    this.url = url
    this.body = body
  }
}

export function statusMessage(status: number): string {
  if (status === 401) return "Your session has ended. Please sign in again."
  if (status === 403) return "You don't have access to this."
  if (status === 404) return "This couldn't be found."
  if (status === 409) return "This conflicts with a newer change. Reload and try again."
  if (status === 413) return "This is too large to send."
  if (status === 429) return "Too many requests. Wait a minute and try again."
  if (status >= 500) return `The server had a problem (${status}). Please try again in a moment.`
  return `The server didn't accept this request (${status}).`
}

function itemText(item: unknown): string | null {
  if (typeof item === "string") return item.trim() || null
  if (!item || typeof item !== "object") return null
  const { msg, loc } = item as { msg?: unknown; loc?: unknown }
  if (typeof msg !== "string" || !msg) return null
  // FastAPI puts the part of the request first ("body"); the rest is the field.
  const field = Array.isArray(loc)
    ? loc.filter((part, i) => i > 0 || !["body", "query", "path", "header"].includes(String(part))).join(".")
    : ""
  return field ? `${field}: ${msg}` : msg
}

// The backend's own explanation: a sentence, a list of sentences, a FastAPI
// validation list, or an object with a message.
function serverReason(body: unknown): string | null {
  const detail = body && typeof body === "object" ? (body as { detail?: unknown }).detail : undefined
  if (typeof detail === "string") {
    return detail === "Internal Server Error" ? null : detail.trim() || null
  }
  if (Array.isArray(detail)) {
    return detail.map(itemText).filter((text) => text !== null).join("; ") || null
  }
  if (detail && typeof detail === "object") {
    const { message } = detail as { message?: unknown }
    if (typeof message === "string") return message.trim() || null
  }
  return null
}

// fetch() rejects with a TypeError when no response arrived; each browser words it differently.
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError && /fetch|network|load failed/i.test(error.message)
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

/**
 * Text for the user about a failed call. The server's reason always wins;
 * `fallback` replaces the general wording when there is none. Check
 * isAbortError first: a cancelled request should show nothing.
 */
export function describeApiError(error: unknown, fallback?: string): string {
  if (error instanceof ApiError) {
    return serverReason(error.body) ?? fallback ?? error.message
  }
  if (isNetworkError(error)) {
    return fallback ?? "Couldn't reach the server. Check your connection and try again."
  }
  if (error instanceof Error && error.message) return error.message
  return fallback ?? "Something went wrong. Please try again."
}

// Shared bits of the KB Suggestions feature: the SWR keys the page and the
// sidebar badge share (so marking a suggestion done updates the badge without
// a refetch race), and the Knowledge Base deep link.

export const KB_SUGGESTIONS_ROUTE = "/knowledge-suggestions"

// Opens the page at one open suggestion, briefly highlighted.
export function kbSuggestionHref(id: string): string {
  return `${KB_SUGGESTIONS_ROUTE}?suggestion=${encodeURIComponent(id)}`
}

export function kbSuggestionCountsKey(hotelId: string) {
  return ["kb-suggestion-counts", hotelId] as const
}

// The KB page opens the named editor section (`?section=<id>`); a suggestion
// with no fitting section just opens the editor.
export function knowledgeBaseHref(sectionId: string | null): string {
  return sectionId
    ? `/knowledge-base?section=${encodeURIComponent(sectionId)}`
    : "/knowledge-base"
}

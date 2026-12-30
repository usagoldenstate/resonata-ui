import type { ChatHistoryMessage, ChatTurn } from "./reporting-chat"

// The backend's limits on a request's history (schemas/reporting_chat.py).
export const HISTORY_MAX_MESSAGES = 30
export const HISTORY_MAX_MESSAGE_CHARS = 8_000
export const HISTORY_MAX_TOTAL_CHARS = 60_000
export const SHORTENED_MARKER = "\n\n[Shortened: the rest of this message is not included.]"

function shorten(text: string): string {
  if (text.length <= HISTORY_MAX_MESSAGE_CHARS) return text
  const kept = text
    .slice(0, HISTORY_MAX_MESSAGE_CHARS - SHORTENED_MARKER.length)
    // Don't leave half of an emoji at the cut.
    .replace(/[\uD800-\uDBFF]$/, "")
  return kept + SHORTENED_MARKER
}

// The newest completed exchanges that fit the limits, oldest first. An exchange
// is a question followed by its finished answer; a question whose answer failed
// or was stopped is left out. The chat panel itself keeps showing full answers.
export function buildHistory(turns: ChatTurn[]): ChatHistoryMessage[] {
  const history: ChatHistoryMessage[] = []
  let total = 0
  for (let i = turns.length - 1; i > 0; i--) {
    const [question, answer] = [turns[i - 1], turns[i]]
    if (answer.role !== "assistant" || answer.status !== "done" || !answer.text) continue
    if (question.role !== "user" || !question.text) continue
    const exchange: ChatHistoryMessage[] = [
      { role: "user", content: shorten(question.text) },
      { role: "assistant", content: shorten(answer.text) },
    ]
    total += exchange[0].content.length + exchange[1].content.length
    if (history.length + 2 > HISTORY_MAX_MESSAGES || total > HISTORY_MAX_TOTAL_CHARS) break
    history.unshift(...exchange)
  }
  return history
}

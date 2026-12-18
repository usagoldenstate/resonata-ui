// Reads a text/event-stream body frame by frame. Frames are
// `event: <name>\ndata: <json>\n\n`; `:` comment frames are keepalives and
// are skipped. Used with apiStream()/apiStreamForm() from lib/api.ts.
export async function* readSseEvents(
  res: Response,
): AsyncGenerator<{ event: string; data: unknown }> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let separator: number
      while ((separator = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, separator)
        buffer = buffer.slice(separator + 2)
        if (!frame.trim() || frame.startsWith(":")) continue
        const eventName = /^event: (.+)$/m.exec(frame)?.[1]
        const dataRaw = /^data: (.+)$/m.exec(frame)?.[1]
        if (!eventName || dataRaw === undefined) continue
        yield { event: eventName, data: JSON.parse(dataRaw) }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

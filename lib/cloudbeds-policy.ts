/** "16:00" → "4 PM", "09:30" → "9:30 AM". */
function spokenClock(time: string) {
  const [hours, minutes] = time.split(":").map(Number)
  const hour = hours % 12 || 12
  return `${hour}${minutes ? ":" + String(minutes).padStart(2, "0") : ""} ${hours < 12 ? "AM" : "PM"}`
}

/**
 * The sentence the agent says, before it knows the caller's arrival date.
 * Same wording as `cancellation_policy_text` in Resonata `schemas/cloudbeds_cancellation.py`.
 */
export function cancellationSentence(days: number, time: string, details: string) {
  const clock = spokenClock(time)
  const rule =
    days === 0
      ? `${clock} on the day of arrival`
      : `${days} ${days === 1 ? "day" : "days"} before arrival at ${clock}`
  const rest = details.trim().replace(/\s+/g, " ")
  return `Free cancellation until ${rule}. ${rest || "After that, a cancellation fee may apply."}`
}

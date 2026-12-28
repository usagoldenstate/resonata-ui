import type { ChangeStatus, ReservationChange, ReservationChangeStay } from "./api"
import { formatShortDate } from "./date-range.ts"

// Wording for what the reservation-change flow did on a call.

const STATUS_LABELS: Record<ChangeStatus, string> = {
  started: "No reservation was looked up",
  not_found: "Reservation not found",
  failed: "System error — nothing was changed",
  looked_up: "Reservation found, but no change was priced",
  unavailable: "The requested stay was not available",
  needs_staff: "Needs front desk review — not changed",
  quoted: "Price given, but not changed (the caller declined or hung up)",
  outcome_unknown: "Outcome unknown — check the reservation in the PMS",
  changed: "Changed",
}

export function changeStatusLabel(status: ChangeStatus, needsVerification = false): string {
  if (status === "changed" && needsVerification) {
    return "Changed, but the result could not be confirmed — check the reservation in the PMS"
  }
  return STATUS_LABELS[status] ?? "Change attempted"
}

/** What the second stay is: only a confirmed change is the guest's new stay. */
export function newStayHeading(change: ReservationChange): string {
  if (change.status === "changed" && !change.needs_verification) return "New stay"
  return change.new?.total_with_taxes || change.new?.total_before_tax ? "Quoted stay" : "Requested stay"
}

function money(amount: string, currency: string | null): string {
  const value = Number(amount)
  if (!Number.isFinite(value)) return amount
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency ?? "" }).format(value)
  } catch {
    // No currency, or not an ISO code.
    return `${value.toFixed(2)}${currency ? ` ${currency}` : ""}`
  }
}

/** A stay as short lines: dates, party, total. Leaves out what is not known. */
export function stayLines(stay: ReservationChangeStay, currency: string | null): string[] {
  const lines: string[] = []
  if (stay.check_in && stay.check_out) {
    lines.push(`${formatShortDate(stay.check_in)} – ${formatShortDate(stay.check_out)}`)
  } else if (stay.check_in) {
    lines.push(`Arriving ${formatShortDate(stay.check_in)}`)
  }
  const party = [
    stay.adults !== null && `${stay.adults} ${stay.adults === 1 ? "adult" : "adults"}`,
    stay.children ? `${stay.children} ${stay.children === 1 ? "child" : "children"}` : false,
  ].filter(Boolean)
  if (party.length) lines.push(party.join(", "))
  if (stay.total_with_taxes) lines.push(`${money(stay.total_with_taxes, currency)} with taxes`)
  else if (stay.total_before_tax) lines.push(`${money(stay.total_before_tax, currency)} before tax`)
  return lines
}

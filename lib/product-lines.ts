// Which products a hotel bought — `hotels.lines` on the backend: the
// reservations line, the sales intake line, or both. The dashboard derives its
// nav, its page guards and the Agent Configuration sections from it, so a
// sales-only hotel never sees reservation reports that could only ever be
// empty (and never a link into them).
//
// Distinct from `sales_line_enabled`, which is the live on/off switch for the
// sales phone line: pausing the line must not hide the inquiries still being
// followed up.

export type HotelLines = "reservations" | "sales" | "both"

// `bookings` narrows `reservations`: the guest line is there AND its agent
// takes bookings. An informational-only hotel has the line (call log, FAQs,
// call metrics) but none of the booking reports, which could only be empty.
export type LineSet = { reservations: boolean; sales: boolean; bookings: boolean }

// A hotel row from an older backend carries no `lines`; every hotel onboarded
// before the field existed is a reservations hotel, so that is the fallback.
export function lineSetOf(
  lines: HotelLines | null | undefined,
  informationalOnly: boolean | null | undefined = false,
): LineSet {
  const value = lines ?? "reservations"
  const reservations = value === "reservations" || value === "both"
  return {
    reservations,
    sales: value === "sales" || value === "both",
    bookings: reservations && !informationalOnly,
  }
}

// The union across a scope (one hotel, or an organization's hotels): a page is
// available when at least one hotel in the scope has its line. Null while the
// hotel list has not loaded yet.
export function scopeLineSet(
  hotels: { lines?: HotelLines | null; informational_only?: boolean | null }[],
): LineSet | null {
  if (hotels.length === 0) return null
  return hotels.reduce<LineSet>(
    (acc, h) => {
      const own = lineSetOf(h.lines, h.informational_only)
      return {
        reservations: acc.reservations || own.reservations,
        sales: acc.sales || own.sales,
        bookings: acc.bookings || own.bookings,
      }
    },
    { reservations: false, sales: false, bookings: false },
  )
}

type LineRule = { line: keyof LineSet; matches: (pathname: string) => boolean }

const prefix = (p: string) => (pathname: string) =>
  pathname === p || pathname.startsWith(`${p}/`)

// Routes that only make sense for one line. Everything unlisted (call log,
// knowledge base, agent configuration, settings, admin pages) is shared.
// Ask Insights lives under /reporting, so it follows the reservation reports.
const LINE_RULES: LineRule[] = [
  { line: "sales", matches: prefix("/agent-config/sales-script") },
  { line: "reservations", matches: (pathname) => pathname === "/" },
  // Booking-only reports, listed before the /reporting prefix they sit under:
  // the first matching rule wins.
  { line: "bookings", matches: prefix("/reporting/revenue") },
  { line: "bookings", matches: prefix("/reporting/not-booked") },
  { line: "reservations", matches: prefix("/reporting") },
  { line: "reservations", matches: prefix("/faqs") },
  // Built from reservations-line calls only (sales calls are not analyzed).
  { line: "reservations", matches: prefix("/knowledge-suggestions") },
  { line: "reservations", matches: prefix("/room-mapping") },
  { line: "reservations", matches: prefix("/rate-mapping") },
  { line: "sales", matches: prefix("/sales-inquiries") },
]

// The line a route needs, or null for a route every hotel has.
export function lineRequiredFor(pathname: string): keyof LineSet | null {
  return LINE_RULES.find((rule) => rule.matches(pathname))?.line ?? null
}

export function routeAvailable(pathname: string, lines: LineSet): boolean {
  const needed = lineRequiredFor(pathname)
  return needed === null || lines[needed]
}

// Where a scope lands when the page it asked for is not part of its plan
// (and where a sales-only hotel lands instead of the dashboard).
export function homeRouteFor(lines: LineSet): string {
  if (!lines.reservations && lines.sales) return "/sales-inquiries"
  return "/"
}

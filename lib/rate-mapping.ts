/** The PMSs that have rate mapping, by `pms_provider`, with the name to show. */
export const RATE_MAPPING_PMS: Record<string, string> = {
  opera: "OPERA",
  cloudbeds: "Cloudbeds",
  stayntouch: "StayNTouch",
}

export const hasRateMapping = (provider?: string | null) =>
  !!provider && Object.hasOwn(RATE_MAPPING_PMS, provider)

export type Visibility = "offer" | "hide" | "unreviewed"

export type Plan = {
  code: string
  title: string
  private?: string
  description: string
  flags: string[]
  rooms: { id: string; rate: string; name: string }[]
  approved: string[][]
  visibility: Visibility
  unsupported: boolean
  missing: boolean
  base: boolean
  sample: boolean | null
  name: string
  included: string
  cancellation: string
  deposit: string
  /** OPERA and StayNTouch: what the PMS holds, read without dates. A null list = could not be read. */
  pms?: PmsDetails | null
}

export type PmsPackage = { name: string; code: string; rhythm: string | null; per: string | null }
export type PmsPolicy = {
  text: string
  code: string
  start: string | null
  end: string | null
  guarantees: string[]
  conditions: string[]
  all_rates: boolean
}
export type PmsDetails = {
  packages: PmsPackage[] | null
  cancellation: PmsPolicy[] | null
  deposit: PmsPolicy[] | null
}

/** Cloudbeds only: the hotel's own policy from Settings. `rates` null = not tied to rates. */
export type HotelPolicies = { cancellation: string; rates: string[] | null; deposit: string }

export type RateFilter = "all" | "offered" | "unreviewed" | "not_offered"

/** One setting for many plans. Blank text means "leave each plan's own text alone". */
export type BulkChange = {
  visibility?: Visibility
  included?: string
  cancellation?: string
  deposit?: string
}

const TEXT = ["included", "cancellation", "deposit"] as const

export const contains = (pairs: string[][], room: Plan["rooms"][number]) =>
  pairs.some(([id, rate]) => id === room.id && rate === room.rate)

/** Drop saved approvals for room/rate pairs the PMS no longer returns; the API refuses them. */
export const withLiveRooms = (p: Plan): Plan => ({
  ...p,
  approved: p.approved.filter((pair) => p.rooms.some((r) => contains([pair], r))),
})

/** Someone marked this plan Offer. An unreviewed plan never counts, even while the agent may use it. */
export const isOffered = (p: Plan) => !p.unsupported && p.visibility === "offer"

/** What the agent can use right now: offered plans, plus unreviewed ones until those are hidden. */
export const agentCanOffer = (p: Plan, strict: boolean) =>
  isOffered(p) || (!p.unsupported && !strict && p.visibility === "unreviewed")

/** A new preferred rate must be marked Offer. The saved one stays valid while the agent can still use it. */
export const canBePreferred = (p: Plan, strict: boolean, saved: string | null) =>
  isOffered(p) || (p.code === saved && agentCanOffer(p, strict))

export function matchesFilter(p: Plan, filter: RateFilter) {
  if (filter === "offered") return isOffered(p)
  if (filter === "unreviewed") return !p.unsupported && p.visibility === "unreviewed"
  if (filter === "not_offered") return p.unsupported || p.visibility === "hide"
  return true
}

/** The base rate is always offered, and a restricted plan can never be; neither has a setting to change. */
export const isSelectable = (p: Plan) => !p.base && (!p.unsupported || p.missing)

/** Rooms whose rate takes its cancellation policy from Settings: the approved ones, or all if none are. */
export function settingsPolicyRooms(p: Plan, policies?: HotelPolicies | null) {
  const approved = p.rooms.filter((r) => contains(p.approved, r))
  const rooms = approved.length ? approved : p.rooms
  const covered = rooms.filter((r) => policies?.rates?.includes(r.rate))
  return { covered, all: covered.length > 0 && covered.length === rooms.length }
}

/** The plan after a bulk change, or null when the change is not allowed on it. */
export function bulkEdit(
  p: Plan,
  change: BulkChange,
  cloudbeds: boolean,
  policies?: HotelPolicies | null,
): Plan | null {
  if (!isSelectable(p)) return null
  const texts = TEXT.filter((k) => change[k]?.trim())
  // A plan the PMS no longer returns can only be hidden.
  if (p.missing && (change.visibility !== "hide" || texts.length)) return null
  const next = withLiveRooms(p)
  for (const k of texts) next[k] = change[k]!.trim()
  if (change.visibility) next.visibility = change.visibility
  // Cloudbeds packages need a guest name, inclusions, both policies and approved rooms first.
  // Settings may already supply either policy.
  const cancellation = next.cancellation.trim() || settingsPolicyRooms(next, policies).all
  const deposit = next.deposit.trim() || policies?.deposit
  if (
    cloudbeds &&
    next.visibility === "offer" &&
    (!next.approved.length || !next.name.trim() || !next.included.trim() || !cancellation || !deposit)
  )
    return null
  const changed = (["visibility", ...TEXT] as const).some((k) => next[k] !== p[k])
  return changed ? next : p
}

const RESTRICTIONS: Record<string, string> = {
  supressRate: "Rate details suppressed", // OPERA's own spelling
  suppressRate: "Rate details suppressed",
  houseUse: "House use",
  complimentary: "Complimentary",
  negotiated: "Negotiated rate",
  dayUse: "Day use",
}

/** Why the agent can never offer a plan, in words. Unknown flags are shown as they came. */
export const restrictionText = (p: Pick<Plan, "flags">) =>
  [...new Set(p.flags.map((f) => RESTRICTIONS[f] ?? f))].join(", ")

const WORDS: Record<string, string> = {
  EveryNight: "every night",
  ArrivalNight: "arrival night only",
  LastNight: "last night only",
  EveryNightExceptArrivalNight: "every night except the first",
  EveryNightExceptLast: "every night except the last",
  EveryNightExceptFirstAndLast: "every night except the first and last",
  FloatingAllowancePerStay: "once per stay",
  PerAdult: "per adult",
  PerChild: "per child",
  PerPerson: "per person",
  PerRoom: "per room",
}
// Unknown PMS values read as words: "CertainNightsOfTheWeek" -> "certain nights of the week".
const words = (v: string) => WORDS[v] ?? v.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()

const day = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  })

/** One PMS policy schedule in words, with its dates and conditions. `today` is YYYY-MM-DD. */
export function policyText(s: PmsPolicy, today: string) {
  const when =
    s.start && s.start > today
      ? day(s.start) + (s.end ? " to " + day(s.end) : " onward")
      : s.end
        ? "until " + day(s.end)
        : ""
  const parts = [
    when,
    s.guarantees.length && "only with guarantee " + s.guarantees.join(", "),
    ...s.conditions.map((c) => "only for " + c),
    s.all_rates && "applies to every rate",
  ].filter(Boolean)
  return (s.text || s.code) + (parts.length ? " (" + parts.join("; ") + ")" : "")
}

/** What the PMS holds for one field, as lines. [] = nothing there, null = could not be read. */
export function pmsLines(
  d: PmsDetails,
  field: "included" | "cancellation" | "deposit",
  today: string,
): string[] | null {
  if (field === "included") {
    if (!d.packages) return null
    return d.packages.map((p) => {
      const how = [p.rhythm, p.per].filter((v): v is string => !!v).map(words)
      return (p.name || p.code) + (how.length ? " (" + how.join(", ") + ")" : "")
    })
  }
  const list = d[field]
  return list ? list.map((s) => policyText(s, today)) : null
}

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
}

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

/** The plan after a bulk change, or null when the change is not allowed on it. */
export function bulkEdit(p: Plan, change: BulkChange, cloudbeds: boolean): Plan | null {
  if (!isSelectable(p)) return null
  const texts = TEXT.filter((k) => change[k]?.trim())
  // A plan the PMS no longer returns can only be hidden.
  if (p.missing && (change.visibility !== "hide" || texts.length)) return null
  const next = withLiveRooms(p)
  for (const k of texts) next[k] = change[k]!.trim()
  if (change.visibility) next.visibility = change.visibility
  // Cloudbeds packages need a guest name, inclusions, both policies and approved rooms first.
  if (
    cloudbeds &&
    next.visibility === "offer" &&
    (!next.approved.length || ![next.name, ...TEXT.map((k) => next[k])].every((v) => v.trim()))
  )
    return null
  const changed = (["visibility", ...TEXT] as const).some((k) => next[k] !== p[k])
  return changed ? next : p
}

// Comparing what is typed with what is saved, for the editors' unsaved checks.

/** Text for a set of form values, equal whenever a save would send the same. */
export function draftKey(values: unknown[]): string {
  return JSON.stringify(values.map((value) => (value instanceof Set ? [...value].sort() : value)))
}

type Room = { room_type_id: string; operator_description: string | null }

/**
 * Drafts for a freshly loaded room list: a description edited since the last
 * save is kept, and every other one follows the server.
 */
export function mergeRoomDrafts(
  drafts: Record<string, string>,
  before: Room[],
  loaded: Room[],
): Record<string, string> {
  const saved = new Map(before.map((room) => [room.room_type_id, room.operator_description ?? ""]))
  return Object.fromEntries(
    loaded.map((room) => {
      const id = room.room_type_id
      const edited = saved.has(id) && id in drafts && drafts[id] !== saved.get(id)
      return [id, edited ? drafts[id] : room.operator_description ?? ""]
    }),
  )
}

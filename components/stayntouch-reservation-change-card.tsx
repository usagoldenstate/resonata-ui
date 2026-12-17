"use client"

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react"
import { CalendarClock, Loader2, RefreshCw, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { CatalogTable, stillListed } from "@/components/stayntouch-cancellation-card"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  ApiError,
  disableStaynTouchReservationChanges,
  fetchStaynTouchReservationChangeSetup,
  saveStaynTouchReservationChangeSetup,
  type StaynTouchReservationChangeSetup,
  type ReservationChangeKind,
} from "@/lib/api"

// The change kinds the voice flow can perform today; the backend rejects any
// other kind (room_type).
const CHANGE_KINDS: { kind: ReservationChangeKind; label: string; detail: string }[] = [
  {
    kind: "dates",
    label: "Stay dates",
    detail:
      "Move, extend or shorten the stay. Booked nights keep their price; added nights are quoted at today's rate.",
  },
  {
    kind: "guests",
    label: "Number of guests",
    detail:
      "Add or remove adults or children, up to what the room type holds. Every night is re-priced at today's rate for the new guest count.",
  },
]

function errorText(error: unknown): string {
  if (error instanceof ApiError && error.body && typeof error.body === "object") {
    const detail = (error.body as { detail?: unknown }).detail
    if (Array.isArray(detail)) {
      return detail
        .map((item) =>
          item && typeof item === "object" && "msg" in item
            ? String((item as { msg: unknown }).msg)
            : String(item),
        )
        .join("; ")
    }
    if (typeof detail === "string") return detail
  }
  return error instanceof Error ? error.message : String(error)
}

// Voice self-service changes to an existing StayNTouch reservation.
export function StaynTouchReservationChangeCard({ hotelId }: { hotelId: string }) {
  const [setup, setSetup] = useState<StaynTouchReservationChangeSetup | null>(null)
  const [origins, setOrigins] = useState<Set<number>>(new Set())
  const [sources, setSources] = useState<Set<number>>(new Set())
  const [kinds, setKinds] = useState<Set<ReservationChangeKind>>(new Set(["dates", "guests"]))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDisable, setConfirmDisable] = useState(false)

  const applySetup = useCallback((next: StaynTouchReservationChangeSetup) => {
    setSetup(next)
    setOrigins(stillListed(next.saved?.allowed_origins, next.catalogs.origins))
    setSources(stillListed(next.saved?.allowed_sources, next.catalogs.sources))
    setKinds(new Set(next.saved?.allowed_changes ?? ["dates", "guests"]))
    setError(null)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      applySetup(await fetchStaynTouchReservationChangeSetup(hotelId))
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [hotelId, applySetup])

  useEffect(() => {
    void load()
  }, [load])

  const readyToSave = kinds.size > 0 && origins.size > 0 && sources.size > 0

  const readiness = setup?.ready
    ? "Ready"
    : setup?.saved ||
        setup?.validation_errors.some((message) => !message.includes("setup is missing"))
      ? "Needs review"
      : "Not configured"
  const verifiedAt = useMemo(() => {
    const value = setup?.saved?.catalog_verified_at
    return value ? new Date(value).toLocaleString() : "Never"
  }, [setup])

  const toggle = <T,>(setter: Dispatch<SetStateAction<Set<T>>>, id: T) => {
    setter((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const save = async () => {
    if (!readyToSave) return
    setSaving(true)
    try {
      const next = await saveStaynTouchReservationChangeSetup(hotelId, {
        allowed_changes: CHANGE_KINDS.map(({ kind }) => kind).filter((kind) => kinds.has(kind)),
        allowed_origin_ids: [...origins],
        allowed_source_ids: [...sources],
      })
      applySetup(next)
      toast.success("StayNTouch reservation-change setup validated and saved.")
    } catch (cause) {
      const message = errorText(cause)
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  const disable = async () => {
    setSaving(true)
    try {
      await disableStaynTouchReservationChanges(hotelId)
      await load()
      toast.success("Self-service reservation changes disabled.")
    } catch (cause) {
      toast.error(errorText(cause))
    } finally {
      setSaving(false)
      setConfirmDisable(false)
    }
  }

  return (
    <>
      <Card className="col-span-2 border-border">
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                <CalendarClock className="h-5 w-5 text-primary" />
              </div>
              <div>
                <CardTitle className="text-base">StayNTouch Reservation Changes</CardTitle>
                <CardDescription className="text-xs">
                  Let callers change a direct booking&apos;s dates or number of guests by phone.
                </CardDescription>
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                setup?.ready
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-amber-100 text-amber-800"
              }`}
            >
              {readiness}
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading booking origins and sources from StayNTouch…
            </div>
          ) : error && !setup ? (
            <div className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">
              {error}
            </div>
          ) : setup ? (
            <>
              {error && (
                <div className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">
                  {error}
                </div>
              )}
              <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
                <div className="font-medium">Readiness checklist</div>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                  <li>{origins.size ? `${origins.size} booking origin(s) approved` : "Approve at least one booking origin"}</li>
                  <li>{sources.size ? `${sources.size} booking source(s) approved` : "Approve at least one booking source"}</li>
                  <li>{kinds.size ? `${kinds.size} kind(s) of change enabled` : "Enable at least one kind of change"}</li>
                  {setup.validation_errors.map((message) => <li key={message}>{message}</li>)}
                </ul>
                <div className="mt-2 text-xs text-muted-foreground">
                  Last successful validation: {verifiedAt}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-sm font-medium">What callers can change</div>
                {CHANGE_KINDS.map(({ kind, label, detail }) => (
                  <label key={kind} className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4"
                      checked={kinds.has(kind)}
                      onChange={() => toggle(setKinds, kind)}
                    />
                    <span>
                      <span className="block text-sm font-medium">{label}</span>
                      <span className="block text-xs text-muted-foreground">{detail}</span>
                    </span>
                  </label>
                ))}
              </div>

              <CatalogTable
                title="Approved booking origins"
                hint="The channel a reservation was booked through (front desk, phone, website, OTA). Approve direct channels only."
                columns={["Allow", "Name", "Description", "Status"]}
                rows={setup.catalogs.origins.map((item) => ({
                  item,
                  checked: origins.has(item.id),
                  values: [item.label, item.description || "—", item.active ? "Active" : "Inactive"],
                  onToggle: () => toggle(setOrigins, item.id),
                }))}
              />
              <CatalogTable
                title="Approved booking sources"
                hint="A reservation must match an approved origin and an approved source. Leave travel sites out: those guests have to change the booking with the site they booked with."
                columns={["Allow", "Code", "Description", "Status"]}
                rows={setup.catalogs.sources.map((item) => ({
                  item,
                  checked: sources.has(item.id),
                  values: [item.label, item.description || "—", item.active ? "Active" : "Inactive"],
                  onToggle: () => toggle(setSources, item.id),
                }))}
              />

              <p className="text-xs text-muted-foreground">
                The agent changes only bookings that match these lists and arrive after today.
                Free-cancellation deadlines are read from each rate&apos;s policy in StayNTouch, so
                there is nothing to enter here. A change that lowers the total on a reservation
                with money paid goes to the Front Desk, and so does adding nights once a room is
                assigned. The caller hears the new total and must
                agree before anything is changed.
              </p>

              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => void load()} disabled={loading || saving}>
                  <RefreshCw className="mr-2 h-4 w-4" /> Refresh from StayNTouch
                </Button>
                <Button onClick={() => void save()} disabled={!readyToSave || saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save and validate
                </Button>
                {setup.saved && (
                  <Button variant="destructive" onClick={() => setConfirmDisable(true)} disabled={saving}>
                    <Trash2 className="mr-2 h-4 w-4" /> Disable self-service
                  </Button>
                )}
              </div>
            </>
          ) : null}
        </CardContent>
      </Card>

      <AlertDialog open={confirmDisable} onOpenChange={setConfirmDisable}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable StayNTouch self-service reservation changes?</AlertDialogTitle>
            <AlertDialogDescription>
              New calls will return to staff transfer behavior immediately. This removes only
              the reviewed reservation-change setup; other PMS settings are preserved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep enabled</AlertDialogCancel>
            <AlertDialogAction onClick={() => void disable()} className="bg-destructive text-white">
              Disable self-service
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

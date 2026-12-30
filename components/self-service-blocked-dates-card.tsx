"use client"

import { useEffect, useState } from "react"
import { CalendarOff, Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useUnsavedGuards } from "@/lib/use-unsaved-guard"
import { describeApiError } from "@/lib/api-error"
import {
  updateHotelOperatorSettings,
  type HotelDetail,
  type SelfServiceBlockedDates,
} from "@/lib/api"

const MAX_RANGES = 50

type Row = { from: string; through: string; note: string }

function toRows(saved: SelfServiceBlockedDates[]): Row[] {
  return saved.map((range) => ({
    from: range.check_in_from,
    through: range.check_in_through,
    note: range.note ?? "",
  }))
}

function rowProblem(row: Row): string | null {
  if (!row.from || !row.through) return "Enter both dates."
  // ISO dates compare correctly as text.
  if (row.through < row.from) return "“Check-in through” is before “Check-in from”."
  return null
}

/**
 * Arrival-date ranges on which the voice agent neither cancels nor changes a
 * reservation. One hotel rule, the same for every PMS; hotel staff edit it.
 */
export function SelfServiceBlockedDatesCard({
  hotelId,
  saved,
  invalid,
  onSaved,
}: {
  hotelId: string
  saved: SelfServiceBlockedDates[]
  invalid: boolean
  onSaved: (detail: HotelDetail) => void
}) {
  const [rows, setRows] = useState<Row[]>(() => toRows(saved))
  const [saving, setSaving] = useState(false)

  const savedKey = JSON.stringify(toRows(saved))
  useEffect(() => {
    setRows(JSON.parse(savedKey) as Row[])
  }, [savedKey])

  const problems = rows.map(rowProblem)
  const dirty = JSON.stringify(rows) !== savedKey
  useUnsavedGuards(dirty, "You have unsaved blocked dates. Leave anyway?")
  const canSave = (dirty || invalid) && problems.every((problem) => problem === null) && !saving

  const update = (index: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)))

  const save = async () => {
    setSaving(true)
    try {
      const detail = await updateHotelOperatorSettings(hotelId, {
        self_service_blocked_dates: rows.map((row) => ({
          check_in_from: row.from,
          check_in_through: row.through,
          note: row.note.trim() || null,
        })),
      })
      onSaved(detail)
      toast.success("Blocked dates saved. They apply to the next call.")
    } catch (cause) {
      toast.error(describeApiError(cause, "The blocked dates could not be saved."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="border-border lg:col-span-2">
      <CardHeader className="pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
            <CalendarOff className="h-5 w-5 text-primary" />
          </div>
          <div>
            <CardTitle className="text-base">Self-service blocked dates</CardTitle>
            <CardDescription className="text-xs">
              Check-in dates on which the agent will not cancel or change a reservation. The
              caller is sent to the Front Desk instead.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {invalid && (
          <div className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">
            The saved dates could not be read, so the agent is sending every cancellation and
            change to the Front Desk. Save this list to fix it.
          </div>
        )}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No dates are blocked. The hotel&apos;s normal cancellation and change rules apply to
            every reservation.
          </p>
        ) : (
          <div className="space-y-3">
            {rows.map((row, index) => (
              <div key={index} className="space-y-1">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_10rem_1fr_auto] sm:items-end">
                  <div className="space-y-1">
                    <Label htmlFor={`blocked-from-${index}`} className="text-xs text-muted-foreground">
                      Check-in from
                    </Label>
                    <Input
                      id={`blocked-from-${index}`}
                      type="date"
                      value={row.from}
                      onChange={(event) => update(index, { from: event.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`blocked-through-${index}`} className="text-xs text-muted-foreground">
                      Check-in through
                    </Label>
                    <Input
                      id={`blocked-through-${index}`}
                      type="date"
                      value={row.through}
                      min={row.from || undefined}
                      onChange={(event) => update(index, { through: event.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`blocked-note-${index}`} className="text-xs text-muted-foreground">
                      Note (optional, staff only)
                    </Label>
                    <Input
                      id={`blocked-note-${index}`}
                      value={row.note}
                      maxLength={200}
                      placeholder="Festival weekend"
                      onChange={(event) => update(index, { note: event.target.value })}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Remove these dates"
                    onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {problems[index] && row.from && row.through && (
                  <p className="text-xs text-destructive">{problems[index]}</p>
                )}
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Both dates are included, and only the check-in date counts: a stay that arrives before a
          blocked range and runs into it follows the normal rules. A caller who asks to move their
          arrival onto a blocked date is also sent to the Front Desk. Removing or shortening a
          range lets the agent handle those dates again.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => setRows((current) => [...current, { from: "", through: "", note: "" }])}
            disabled={rows.length >= MAX_RANGES || saving}
          >
            <Plus className="mr-2 h-4 w-4" /> Add dates
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save blocked dates
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

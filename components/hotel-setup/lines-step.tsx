"use client"

// Step 2 — the lines choice made on the identity page, confirmable here.
// It is the switch that makes whole later steps apply or not, so it gets its
// own page rather than being buried in the create form's summary.

import * as React from "react"

import {
  patchSetupProgress,
  updateHotelPlatformSettings,
  type LinesMode,
} from "@/lib/api"

import { LINE_CHOICES } from "./identity-step"
import { Notice, StepCard, StepNav, describeApiError, type StepContext } from "./shared"
import { cn } from "@/lib/utils"

// What the reservations line does once it answers. "Informational only" is
// `hotels.informational_only`: the agent answers from the knowledge base and
// transfers, with no PMS behind it — so the PMS, catalog, reservation-flow
// and delivery steps stop applying, the same way they do for a sales-only hotel.
const RESERVATIONS_ROLE_CHOICES: { value: boolean; label: string; blurb: string }[] = [
  {
    value: false,
    label: "Takes bookings",
    blurb:
      "Checks availability, quotes rates and sends a booking link. Needs the PMS and a reservation flow.",
  },
  {
    value: true,
    label: "Informational only",
    blurb:
      "Answers questions from the knowledge base and transfers callers. No bookings, changes or cancellations, and no PMS needed.",
  },
]

export function LinesStep({ ctx }: { ctx: StepContext }) {
  const { hotelId, detail, linesMode, reload, goNext, goBack, hasBack } = ctx
  const savedInformational = detail.informational_only ?? false
  const [mode, setMode] = React.useState<LinesMode>(linesMode)
  const [informational, setInformational] = React.useState(savedInformational)
  const hasReservations = mode !== "sales"
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      // First, because it is the write the backend can refuse (switching an
      // active hotel back to bookings without its PMS in place). Left alone
      // for a sales-only hotel: the setting only affects the reservations line.
      if (hasReservations && informational !== savedInformational) {
        await updateHotelPlatformSettings(hotelId, { informational_only: informational })
      }
      await patchSetupProgress(hotelId, {
        lines_mode: mode,
        step: "lines",
        status: "done",
      })
      await reload()
      goNext()
    } catch (e) {
      setError(describeApiError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <StepCard
        title="Which lines does this hotel run?"
        description="The guest line answers guests calling the hotel. Sales intake answers the sales department's no-answer forward and records event inquiries."
      >
        <div className="grid gap-2 sm:grid-cols-3">
          {LINE_CHOICES.map((choice) => (
            <button
              type="button"
              key={choice.value}
              onClick={() => setMode(choice.value)}
              aria-pressed={mode === choice.value}
              className={cn(
                "flex w-full flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
                mode === choice.value
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-foreground/30 hover:bg-muted/40",
              )}
            >
              <span className="text-sm font-medium">{choice.label}</span>
              <span className="text-[11px] leading-relaxed text-muted-foreground">
                {choice.blurb}
              </span>
            </button>
          ))}
        </div>
        {mode !== linesMode ? (
          <Notice tone="warn">
            Changing this changes which steps apply. Anything already saved on a step that
            stops applying is kept, just no longer asked for.
          </Notice>
        ) : null}
      </StepCard>
      {hasReservations ? (
        <StepCard
          title="What does the guest line agent do?"
          description="Choose informational only for a hotel that wants its calls answered and routed, but keeps bookings with its own staff."
        >
          <div className="grid gap-2 sm:grid-cols-2">
            {RESERVATIONS_ROLE_CHOICES.map((choice) => (
              <button
                type="button"
                key={choice.label}
                onClick={() => setInformational(choice.value)}
                aria-pressed={informational === choice.value}
                className={cn(
                  "flex w-full flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
                  informational === choice.value
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-foreground/30 hover:bg-muted/40",
                )}
              >
                <span className="text-sm font-medium">{choice.label}</span>
                <span className="text-[11px] leading-relaxed text-muted-foreground">
                  {choice.blurb}
                </span>
              </button>
            ))}
          </div>
          {informational !== savedInformational ? (
            <Notice tone="warn">
              {informational
                ? "The PMS, room catalog, reservation flow and delivery steps will stop applying. Callers who want to book, change or cancel are transferred, so make sure a transfer department covers reservations."
                : "The PMS, room catalog, reservation flow and delivery steps will apply again. An active hotel can only switch back once its PMS credentials and booking engine are in place."}
            </Notice>
          ) : null}
        </StepCard>
      ) : null}
      <StepNav
        onBack={goBack}
        hasBack={hasBack}
        onNext={save}
        saving={saving}
        error={error}
      />
    </div>
  )
}

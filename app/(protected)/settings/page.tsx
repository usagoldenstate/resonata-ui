"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { describeApiError, isAbortError } from "@/lib/api-error"
import { confirmDiscardUnsaved } from "@/lib/unsaved-guard"
import { useUnsavedGuards } from "@/lib/use-unsaved-guard"
import { TagInput } from "@/components/tag-input"
import {
  Building2,
  Globe,
  Layers,
  Megaphone,
  BellRing,
  PhoneOff,
  Save,
  Loader2,
  Lock,
  TriangleAlert,
  Users,
} from "lucide-react"
import { toast } from "sonner"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { OptionSelect } from "@/components/ui/option-select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Sidebar } from "@/components/sidebar"
import { SetupHealthCard } from "@/components/hotel-setup/setup-health-card"
import { LeadDeliveryCard } from "@/components/lead-delivery-card"
import { SelfServiceBlockedDatesCard } from "@/components/self-service-blocked-dates-card"
import { OperaCancellationCard } from "@/components/opera-cancellation-card"
import { OperaReservationChangeCard } from "@/components/opera-reservation-change-card"
import { StaynTouchCancellationCard } from "@/components/stayntouch-cancellation-card"
import { CloudbedsCancellationCard } from "@/components/cloudbeds-cancellation-card"
import { CloudbedsReservationChangeCard } from "@/components/cloudbeds-reservation-change-card"
import { useHotel } from "@/lib/hotel-context"
import { useCurrentUser } from "@/lib/current-user-context"
import { lineSetOf, type HotelLines } from "@/lib/product-lines"
import {
  type HotelDetail,
  type HotelOperatorUpdate,
  type HotelPlatformUpdate,
  type Organization,
  type SalesFollowUpReminder,
  fetchOrganizations,
  fetchHotelDetail,
  updateHotelOperatorSettings,
  updateHotelPlatformSettings,
} from "@/lib/api"

import { splitEmailFrom, composeEmailFrom } from "@/lib/email-sender"

function PlatformOnlyHint() {
  return (
    <span className="ml-2 inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground align-middle">
      <Lock className="h-2.5 w-2.5" />
      Platform admin
    </span>
  )
}

// One name per line, trimmed, blanks dropped, de-duplicated case-insensitively.
// Mirrors the server's normalization so the saved-state diff doesn't report a
// change the backend would have collapsed anyway.
// Mirrors the backend roster and hotel-number limits (api/admin.py).
const MAX_SALES_REPS = 50
const MAX_SALES_REP_NAME = 80
const MAX_IGNORED_NUMBERS = 20
// What the backend reports for a hotel that never saved a setting: off, with
// the values the editor starts from (schemas/hotel.py::parse_sales_follow_up_reminder).
const DEFAULT_FOLLOW_UP_REMINDER: SalesFollowUpReminder = {
  enabled: false,
  first_after_hours: 48,
  max_reminders: 1,
  repeat_every_hours: 48,
}
const FIRST_REMINDER_HOURS = { min: 4, max: 336 }
const REPEAT_REMINDER_HOURS = { min: 24, max: 720 }

function followUpReminderProblem(value: SalesFollowUpReminder): string | null {
  const inRange = (n: number, range: { min: number; max: number }) =>
    Number.isInteger(n) && n >= range.min && n <= range.max
  if (!inRange(value.first_after_hours, FIRST_REMINDER_HOURS)) {
    return `The first reminder must be between ${FIRST_REMINDER_HOURS.min} and ${FIRST_REMINDER_HOURS.max} hours (14 days).`
  }
  if (!inRange(value.repeat_every_hours, REPEAT_REMINDER_HOURS)) {
    return `Reminders must be between ${REPEAT_REMINDER_HOURS.min} and ${REPEAT_REMINDER_HOURS.max} hours apart.`
  }
  return null
}

// An unreadable saved setting always counts as changed: the form shows the
// defaults in its place, and saving them is what turns reminders back on.
function followUpReminderChanged(
  value: SalesFollowUpReminder,
  detail: HotelDetail,
): boolean {
  return (
    Boolean(detail.sales_follow_up_reminder_invalid) ||
    JSON.stringify(value) !==
      JSON.stringify(detail.sales_follow_up_reminder ?? DEFAULT_FOLLOW_UP_REMINDER)
  )
}

// A loose client-side check; the backend normalizes to E.164 and refuses
// anything it can't parse, with the offending value in the message.
function phoneProblem(value: string): string | null {
  const digits = value.replace(/\D/g, "")
  return /^[+\d\s().-]+$/.test(value) &&
    digits.length >= 7 &&
    digits.length <= 15
    ? null
    : `“${value}” isn't a valid phone number.`
}

// The AI agent numbers must be strict E.164, the same check the setup wizard
// uses. Only a changed value is checked: the saved one was normalized by the
// backend, which re-validates (and refuses a number another hotel holds).
const E164_RE = /^\+[1-9]\d{9,14}$/

type AgentNumberChange = { line: string; current: string | null; next: string | null }

type SettingsTab = "general" | "delivery" | "team" | "advanced"

export default function SettingsPage() {
  const { hotelId } = useHotel()
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      {/* A fresh form per hotel: nothing typed or still loading for one can
          reach another. */}
      <SettingsForm key={hotelId ?? "none"} />
    </div>
  )
}

function SettingsForm() {
  const { hotelId, hotels, accessState, refresh: refreshHotels } = useHotel()
  const { isPlatformAdmin } = useCurrentUser()

  // ── Backend-backed hotel state ────────────────────────────────────────────
  // `detail` is the last-saved baseline; the form fields below are the editable
  // draft. Saving diffs the draft against `detail` so we only send changed keys.
  const [detail, setDetail] = useState<HotelDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general")

  const [hotelName, setHotelName] = useState("")
  const [senderName, setSenderName] = useState("")
  const [salesSenderName, setSalesSenderName] = useState("")
  const [salesSenderEmail, setSalesSenderEmail] = useState("")
  const [email, setEmail] = useState("")
  const [inboundNumber, setInboundNumber] = useState("")
  // The number the AI agent answers on for reservations (platform-admin only).
  // Calls are matched to a hotel by the number dialed.
  const [agentPhoneNumber, setAgentPhoneNumber] = useState("")
  // Organization membership (platform-admin only). "" = independent hotel.
  // The org list loads once for admins; the select is the only writer.
  const [organizationId, setOrganizationId] = useState("")
  const [organizations, setOrganizations] = useState<Organization[] | null>(
    null,
  )
  // Twilio SMS sender (platform-admin only). Setting it is what lets the agent
  // offer "emailed or texted?"; clearing it retires the choice.
  const [twilioFromNumber, setTwilioFromNumber] = useState("")
  // Sales intake line (platform-admin only) — see the "Sales Intake Line" card.
  const [salesLineEnabled, setSalesLineEnabled] = useState(false)
  const [salesRecordingLinkEnabled, setSalesRecordingLinkEnabled] = useState(true)
  const [salesAgentPhoneNumber, setSalesAgentPhoneNumber] = useState("")
  // Which products the hotel bought (platform-admin only). Sections below
  // follow the SAVED value, so fields don't vanish mid-edit.
  const [productLines, setProductLines] = useState<HotelLines>("reservations")
  const [informationalOnly, setInformationalOnly] = useState(false)
  // Sales team roster — operator-editable (unlike the sales-line fields
  // above). Edited as tags; normalized server-side on save.
  const [salesRepNames, setSalesRepNames] = useState<string[]>([])
  // The hotel's own numbers (a phone-system trunk) never treated as a guest's
  // caller ID. Edited as tags; the backend stores them E.164.
  const [ignoredNumbers, setIgnoredNumbers] = useState<string[]>([])
  // Reminder emails for inquiries nobody has followed up. Operator-editable.
  const [followUpReminder, setFollowUpReminder] =
    useState<SalesFollowUpReminder>(DEFAULT_FOLLOW_UP_REMINDER)
  const [timezone, setTimezone] = useState("America/New_York")
  const currency = detail?.currency ?? ""

  const applyDetail = useCallback((d: HotelDetail) => {
    setDetail(d)
    setHotelName(d.display_name)
    const { name, email } = splitEmailFrom(d.email_from)
    const salesSender = splitEmailFrom(d.sales_email_from)
    setSalesSenderName(salesSender.name)
    setSalesSenderEmail(salesSender.email)
    setSenderName(name)
    setEmail(email)
    setInboundNumber(d.inbound_phone_number ?? "")
    setAgentPhoneNumber(d.agent_phone_number ?? "")
    setOrganizationId(d.organization_id ?? "")
    setTwilioFromNumber(d.twilio_from_number ?? "")
    setSalesLineEnabled(d.sales_line_enabled ?? false)
    setSalesRecordingLinkEnabled(d.sales_recording_link_enabled ?? true)
    setSalesAgentPhoneNumber(d.sales_agent_phone_number ?? "")
    setProductLines(d.lines ?? "reservations")
    setInformationalOnly(d.informational_only ?? false)
    setSalesRepNames(d.sales_rep_names ?? [])
    setIgnoredNumbers(d.sales_ignored_caller_numbers ?? [])
    setFollowUpReminder(d.sales_follow_up_reminder ?? DEFAULT_FOLLOW_UP_REMINDER)
    setTimezone(d.timezone)
  }, [])

  useEffect(() => {
    if (!isPlatformAdmin) return
    const controller = new AbortController()
    fetchOrganizations({ signal: controller.signal })
      .then(setOrganizations)
      .catch((e) => {
        if (isAbortError(e)) return
        setOrganizations([])
        toast.error("Could not load organizations.")
      })
    return () => controller.abort()
  }, [isPlatformAdmin])

  // Bumped by the retry button to run the load again.
  const [loadAttempt, setLoadAttempt] = useState(0)
  useEffect(() => {
    if (!hotelId) return
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    fetchHotelDetail(hotelId, { signal: controller.signal })
      .then((d) => {
        applyDetail(d)
        setLoading(false)
      })
      .catch((e) => {
        if (isAbortError(e)) return
        setLoadError(describeApiError(e))
        setLoading(false)
      })
    return () => controller.abort()
  }, [hotelId, applyDetail, loadAttempt])

  const dirty =
    detail !== null &&
    (hotelName.trim() !== detail.display_name ||
      timezone !== detail.timezone ||
      JSON.stringify(salesRepNames) !==
        JSON.stringify(detail.sales_rep_names ?? []) ||
      JSON.stringify(ignoredNumbers) !==
        JSON.stringify(detail.sales_ignored_caller_numbers ?? []) ||
      followUpReminderChanged(followUpReminder, detail) ||
      (isPlatformAdmin &&
        (senderName.trim() !== splitEmailFrom(detail.email_from).name ||
          salesSenderName.trim() !==
            splitEmailFrom(detail.sales_email_from).name ||
          composeEmailFrom(senderName, email) !== (detail.email_from ?? null) ||
          composeEmailFrom(salesSenderName, salesSenderEmail) !==
            (detail.sales_email_from ?? null) ||
          (inboundNumber.trim() || null) !==
            (detail.inbound_phone_number ?? null) ||
          (agentPhoneNumber.trim() || null) !==
            (detail.agent_phone_number ?? null) ||
          (salesAgentPhoneNumber.trim() || null) !==
            (detail.sales_agent_phone_number ?? null) ||
          (twilioFromNumber.trim() || null) !==
            (detail.twilio_from_number ?? null) ||
          (organizationId || null) !== (detail.organization_id ?? null) ||
          salesLineEnabled !== (detail.sales_line_enabled ?? false) ||
          salesRecordingLinkEnabled !== (detail.sales_recording_link_enabled ?? true) ||
          productLines !== (detail.lines ?? "reservations") ||
          informationalOnly !== (detail.informational_only ?? false))))

  useUnsavedGuards(dirty, "You have unsaved Settings changes. Leave anyway?")
  useEffect(() => {
    if (dirty) setSaved(false)
  }, [dirty])

  const [showNumberConfirm, setShowNumberConfirm] = useState(false)

  // The agent numbers decide which calls reach this hotel at all, so changing
  // either line's number goes through the confirm dialog.
  const agentNumberChanges: AgentNumberChange[] = []
  if (detail && isPlatformAdmin) {
    const nextAgent = agentPhoneNumber.trim() || null
    if (nextAgent !== (detail.agent_phone_number ?? null)) {
      agentNumberChanges.push({
        line: "Reservations",
        current: detail.agent_phone_number ?? null,
        next: nextAgent,
      })
    }
    const nextSalesAgent = salesAgentPhoneNumber.trim() || null
    if (nextSalesAgent !== (detail.sales_agent_phone_number ?? null)) {
      agentNumberChanges.push({
        line: "Sales",
        current: detail.sales_agent_phone_number ?? null,
        next: nextSalesAgent,
      })
    }
  }

  const canSave =
    dirty && !saving && !loading && loadError === null && detail?.hotel_id === hotelId

  const handleSaveClick = () => {
    if (!canSave) return
    if (agentNumberChanges.length > 0) {
      for (const change of agentNumberChanges) {
        if (change.next && !E164_RE.test(change.next)) {
          toast.error(`The ${change.line.toLowerCase()} agent number must be E.164, e.g. +14075551234.`)
          return
        }
      }
      const reservations = agentPhoneNumber.trim()
      if (reservations && reservations === salesAgentPhoneNumber.trim()) {
        toast.error("The guest and sales agent numbers must differ — one number is one line.")
        return
      }
      setShowNumberConfirm(true)
      return
    }
    void handleSave()
  }

  const handleSave = async () => {
    if (!hotelId || !detail) return
    setSaving(true)
    try {
      let latest: HotelDetail | null = null

      // Operator-safe fields (PUT /admin/hotels/{id}) — send only what changed.
      const opBody: HotelOperatorUpdate = {}
      const nextName = hotelName.trim()
      if (nextName && nextName !== detail.display_name)
        opBody.display_name = nextName
      if (timezone !== detail.timezone) opBody.timezone = timezone
      // email_from / sales_email_from: the backend rejects (422) an operator
      // PUT that changes or clears either, so only platform admins ever put
      // them in this body (the inputs are read-only for everyone else).
      if (isPlatformAdmin) {
        if (senderName.trim() && !email.trim()) {
          throw new Error(
            "Enter a reservations sender email address, or clear both sender fields to use the default.",
          )
        }
        if (salesSenderName.trim() && !salesSenderEmail.trim()) {
          throw new Error(
            "Enter a sales sender email address, or clear both sales sender fields to use the default.",
          )
        }
        const nextSalesEmailFrom = composeEmailFrom(
          salesSenderName,
          salesSenderEmail,
        )
        if (nextSalesEmailFrom !== (detail.sales_email_from ?? null)) {
          opBody.sales_email_from = nextSalesEmailFrom
        }
        const nextEmailFrom = composeEmailFrom(senderName, email)
        if (nextEmailFrom !== (detail.email_from ?? null))
          opBody.email_from = nextEmailFrom
      }
      if (
        salesRepNames.join("\n") !== (detail.sales_rep_names ?? []).join("\n")
      ) {
        opBody.sales_rep_names = salesRepNames
      }
      if (
        ignoredNumbers.join("\n") !==
        (detail.sales_ignored_caller_numbers ?? []).join("\n")
      ) {
        opBody.sales_ignored_caller_numbers = ignoredNumbers
      }
      if (followUpReminderChanged(followUpReminder, detail)) {
        const problem = followUpReminderProblem(followUpReminder)
        if (problem) throw new Error(problem)
        opBody.sales_follow_up_reminder = followUpReminder
      }
      if (Object.keys(opBody).length > 0) {
        latest = await updateHotelOperatorSettings(hotelId, opBody)
      }

      // Platform-admin-only fields (PATCH /platform-settings).
      if (isPlatformAdmin) {
        const pfBody: HotelPlatformUpdate = {}
        const nextInbound = inboundNumber.trim() || null
        if (nextInbound !== (detail.inbound_phone_number ?? null)) {
          pfBody.inbound_phone_number = nextInbound
        }
        const nextAgent = agentPhoneNumber.trim() || null
        if (nextAgent !== (detail.agent_phone_number ?? null)) {
          pfBody.agent_phone_number = nextAgent
        }
        const nextOrg = organizationId || null
        if (nextOrg !== (detail.organization_id ?? null)) {
          pfBody.organization_id = nextOrg
        }
        const nextTwilio = twilioFromNumber.trim() || null
        if (nextTwilio !== (detail.twilio_from_number ?? null)) {
          pfBody.twilio_from_number = nextTwilio
        }
        // Sales intake line. The backend validates these together (enabling
        // requires a saved inquiry recipient), so send
        // whatever changed in one PATCH.
        if (salesLineEnabled !== (detail.sales_line_enabled ?? false)) {
          pfBody.sales_line_enabled = salesLineEnabled
        }
        if (salesRecordingLinkEnabled !== (detail.sales_recording_link_enabled ?? true)) {
          pfBody.sales_recording_link_enabled = salesRecordingLinkEnabled
        }
        const nextSalesAgent = salesAgentPhoneNumber.trim() || null
        if (nextSalesAgent !== (detail.sales_agent_phone_number ?? null)) {
          pfBody.sales_agent_phone_number = nextSalesAgent
        }
        // Validated together with the sales-line switch, so adding the sales
        // line and switching it on can be one save.
        if (informationalOnly !== (detail.informational_only ?? false)) {
          pfBody.informational_only = informationalOnly
        }
        if (productLines !== (detail.lines ?? "reservations")) {
          pfBody.lines = productLines
        }
        if (Object.keys(pfBody).length > 0) {
          latest = await updateHotelPlatformSettings(hotelId, pfBody)
        }
      }

      if (latest) {
        applyDetail(latest)
        // Nav, page guards and the hotel picker read the shared /me/hotels
        // list, not this page's state: re-read it so a change of product
        // lines (or name/timezone) shows up without a full reload.
        void refreshHotels({ quiet: true })
        toast.success("Settings saved.")
        setSaved(true)
        setTimeout(() => setSaved(false), 2000)
      } else {
        toast.info("No changes to save.")
      }
    } catch (e) {
      toast.error(describeApiError(e))
    } finally {
      setSaving(false)
    }
  }

  const savedLines = lineSetOf(detail?.lines)
  const activeSettingsTab =
    (settingsTab === "team" && !savedLines.sales) ||
    (settingsTab === "advanced" && !isPlatformAdmin)
      ? "general"
      : settingsTab
  // A tab stays mounted once it has been opened, so a card keeps what was typed
  // in it. Not before: the Advanced cards read the PMS when they mount.
  const [openedTabs, setOpenedTabs] = useState<ReadonlySet<SettingsTab>>(new Set())
  useEffect(() => {
    setOpenedTabs((prev) => (prev.has(activeSettingsTab) ? prev : new Set(prev).add(activeSettingsTab)))
  }, [activeSettingsTab])
  const tabContent = (tab: SettingsTab) => ({
    value: tab,
    forceMount: openedTabs.has(tab) || undefined,
  })

  useEffect(() => {
    const syncTab = () => {
      const tab = window.location.hash.slice(1)
      setSettingsTab(
        ["delivery", "team", "advanced"].includes(tab)
          ? (tab as SettingsTab)
          : "general",
      )
    }
    syncTab()
    window.addEventListener("hashchange", syncTab)
    return () => window.removeEventListener("hashchange", syncTab)
  }, [hotelId])

  const selectedHotelName =
    hotels.find((h) => h.hotel_id === hotelId)?.display_name ?? hotelId ?? ""

  return (
      <main className="app-content min-w-0 flex-1 p-4 sm:p-8">
        {/* Header */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold text-foreground">Settings</h2>
            <p className="text-sm text-muted-foreground mt-1">
              {selectedHotelName
                ? `Manage hotel details, team and connections for ${selectedHotelName}`
                : "Manage your hotel and system preferences"}
            </p>
          </div>
          <Button
            onClick={handleSaveClick}
            disabled={!canSave}
            className="bg-primary hover:bg-primary/90 text-white"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Save className="w-4 h-4 mr-2" />
            )}
            {saved ? "Saved!" : saving ? "Saving..." : "Save all settings"}
          </Button>
        </div>

        <AlertDialog open={showNumberConfirm} onOpenChange={setShowNumberConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                <TriangleAlert className="h-5 w-5 text-destructive" />
                {agentNumberChanges.length > 1
                  ? "Change the AI agent phone numbers?"
                  : "Change the AI agent phone number?"}
              </AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-left">
                  <p>
                    These are the numbers the AI agent answers on. Calls reach them through the
                    LiveKit SIP trunk and are matched to this hotel by the number dialed, so if a
                    number is wrong, callers to the real one reach no one until it&apos;s fixed.
                  </p>
                  {agentNumberChanges.map((change) => (
                    <div
                      key={change.line}
                      className="rounded-md border border-border bg-muted/50 px-3 py-2 text-xs"
                    >
                      <div className="font-medium text-foreground">{change.line} line</div>
                      <div>
                        <span className="text-muted-foreground">Current: </span>
                        <span className="font-mono">{change.current || "(none)"}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">New: </span>
                        <span className="font-mono">{change.next || "(none)"}</span>
                      </div>
                    </div>
                  ))}
                  <p>
                    A number that is already set up in LiveKit (for example, one moving between
                    this hotel&apos;s guest and sales lines) follows the change on the next
                    call. A brand-new number, or one you remove, also needs the LiveKit telephony
                    provisioning re-run. Either way, make a test call to the number.
                  </p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setShowNumberConfirm(false)
                  void handleSave()
                }}
                className="bg-destructive text-white hover:bg-destructive/90"
              >
                Yes, change it
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {!hotelId ? (
          <StateNotice
            tone="muted"
            message={
              accessState === "no-access"
                ? "Your account isn't set up for any hotels yet. Contact Resonata to have your account configured."
                : "Select a hotel to view its settings."
            }
          />
        ) : loading ? (
          <StateNotice tone="muted" message="Loading hotel settings..." />
        ) : loadError ? (
          <div className="space-y-3">
            <StateNotice tone="error" message={loadError} />
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLoadAttempt((n) => n + 1)}
            >
              Try again
            </Button>
          </div>
        ) : (
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <p className="text-xs text-muted-foreground" role="status">
              {dirty ? "Unsaved changes · " : ""}Save all settings applies edits
              across these tabs.
            </p>
            <Tabs
              value={activeSettingsTab}
              onValueChange={(value) => setSettingsTab(value as SettingsTab)}
              className="gap-5"
            >
              <TabsList
                aria-label="Settings sections"
                className="h-auto flex-wrap justify-start"
              >
                <TabsTrigger value="general">Hotel details</TabsTrigger>
                <TabsTrigger value="delivery">Phone &amp; email</TabsTrigger>
                {savedLines.sales && (
                  <TabsTrigger value="team">Team</TabsTrigger>
                )}
                {isPlatformAdmin && (
                  <TabsTrigger value="advanced">Advanced</TabsTrigger>
                )}
              </TabsList>
              <TabsContent {...tabContent("general")} className="data-[state=inactive]:hidden">
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <Card className="border-border">
                    <CardHeader className="pb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                          <Building2 className="w-5 h-5 text-primary" />
                        </div>
                        <div>
                          <CardTitle className="text-base">
                            Hotel Information
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Basic details about your property
                          </CardDescription>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="space-y-2">
                        <Label
                          htmlFor="hotelName"
                          className="text-xs text-muted-foreground"
                        >
                          Hotel Name
                        </Label>
                        <Input
                          id="hotelName"
                          value={hotelName}
                          onChange={(e) => setHotelName(e.target.value)}
                          className="bg-card border-border"
                        />
                      </div>
                      {isPlatformAdmin && (
                        <div className="space-y-2">
                          <Label
                            htmlFor="organizationId"
                            className="text-xs text-muted-foreground"
                          >
                            Organization
                          </Label>
                          <OptionSelect
                            id="organizationId"
                            value={organizationId}
                            onValueChange={setOrganizationId}
                            disabled={organizations === null}
                            options={[
                              {
                                value: "",
                                label: "Independent (no organization)",
                              },
                              ...(organizations ?? []).map((org) => ({
                                value: org.organization_id,
                                label: org.display_name,
                              })),
                            ]}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            The management company this hotel belongs to. Users
                            granted the organization see this hotel immediately;
                            its call history moves with it. Create organizations
                            under Dev Pages → Organizations.
                          </p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                  <Card className="border-border">
                    <CardHeader className="pb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                          <Globe className="w-5 h-5 text-primary" />
                        </div>
                        <div>
                          <CardTitle className="text-base">
                            Regional Settings
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Timezone and currency
                          </CardDescription>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="space-y-2">
                        <Label
                          htmlFor="timezone"
                          className="text-xs text-muted-foreground"
                        >
                          Timezone
                        </Label>
                        <Select value={timezone} onValueChange={setTimezone}>
                          <SelectTrigger className="bg-card border-border">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="America/New_York">
                              Eastern Time (ET)
                            </SelectItem>
                            <SelectItem value="America/Chicago">
                              Central Time (CT)
                            </SelectItem>
                            <SelectItem value="America/Denver">
                              Mountain Time (MT)
                            </SelectItem>
                            <SelectItem value="America/Los_Angeles">
                              Pacific Time (PT)
                            </SelectItem>
                            <SelectItem value="Europe/London">
                              London (GMT)
                            </SelectItem>
                            <SelectItem value="Europe/Paris">
                              Paris (CET)
                            </SelectItem>
                            {/* Surface the stored zone even if it's outside the short list above. */}
                            {timezone &&
                              ![
                                "America/New_York",
                                "America/Chicago",
                                "America/Denver",
                                "America/Los_Angeles",
                                "Europe/London",
                                "Europe/Paris",
                              ].includes(timezone) && (
                                <SelectItem value={timezone}>
                                  {timezone}
                                </SelectItem>
                              )}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label
                          htmlFor="currency"
                          className="text-xs text-muted-foreground"
                        >
                          Currency
                        </Label>
                        <Input
                          id="currency"
                          value={currency}
                          disabled
                          className="bg-card border-border disabled:opacity-70"
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Set at onboarding.
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                  {savedLines.reservations && hotelId && detail && (
                    <SelfServiceBlockedDatesCard
                      hotelId={hotelId}
                      saved={detail.self_service_blocked_dates ?? []}
                      invalid={detail.self_service_blocked_dates_invalid ?? false}
                      onSaved={setDetail}
                    />
                  )}
                </div>
              </TabsContent>
              <TabsContent {...tabContent("delivery")} className="data-[state=inactive]:hidden">
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  {savedLines.reservations && (
                    <Card className="border-border">
                      <CardHeader className="pb-4">
                        <CardTitle className="text-base">
                          Reservations Delivery
                        </CardTitle>
                        <CardDescription className="text-xs">
                          The reservations phone numbers and the sender guests
                          see on booking emails.
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <div className="space-y-2">
                          <Label
                            htmlFor="inboundNumber"
                            className="text-xs text-muted-foreground"
                          >
                            Guest-Facing Phone Number
                            {!isPlatformAdmin && <PlatformOnlyHint />}
                          </Label>
                          <Input
                            id="inboundNumber"
                            value={inboundNumber}
                            onChange={(e) => setInboundNumber(e.target.value)}
                            disabled={!isPlatformAdmin}
                            placeholder="+15551234567"
                            className="bg-card border-border disabled:opacity-70"
                          />
                          <p className="text-[11px] text-muted-foreground">
                            Shown to guests in booking confirmation emails as
                            the number to call back.
                          </p>
                        </div>

                        <div className="space-y-2">
                          <Label
                            htmlFor="twilioFromNumber"
                            className="text-xs text-muted-foreground"
                          >
                            Text Message Sender Number
                            {!isPlatformAdmin && <PlatformOnlyHint />}
                          </Label>
                          <Input
                            id="twilioFromNumber"
                            value={twilioFromNumber}
                            onChange={(e) =>
                              setTwilioFromNumber(e.target.value)
                            }
                            disabled={!isPlatformAdmin}
                            placeholder={
                              isPlatformAdmin
                                ? "+13602180737"
                                : "Not set — links are emailed only"
                            }
                            className="bg-card border-border disabled:opacity-70"
                          />
                          <p className="text-[11px] text-muted-foreground">
                            {isPlatformAdmin
                              ? "Twilio number booking links are texted from. When set, the agent offers guests a choice of email or text; leave blank for email only. The Twilio account credentials must also be configured on the server, or text sends will fail."
                              : "The phone number guests receive booking-link text messages from. When it is set, the agent offers guests a choice of email or text; otherwise links are emailed only."}
                          </p>
                        </div>
                        <div className="space-y-2">
                          <Label
                            htmlFor="senderName"
                            className="text-xs text-muted-foreground"
                          >
                            Reservations Sender Name
                            {!isPlatformAdmin && <PlatformOnlyHint />}
                          </Label>
                          <Input
                            id="senderName"
                            value={senderName}
                            onChange={(e) => setSenderName(e.target.value)}
                            disabled={!isPlatformAdmin}
                            placeholder="Hotel name"
                            className="bg-card border-border disabled:opacity-70"
                          />
                          <p className="text-[11px] text-muted-foreground">
                            Friendly name guests see on reservation-link and
                            card-hold emails.
                            {!isPlatformAdmin &&
                              " Only Resonata can change the sender address."}
                          </p>
                        </div>
                        <div className="space-y-2">
                          <Label
                            htmlFor="email"
                            className="text-xs text-muted-foreground"
                          >
                            Reservations Sender Email Address
                            {!isPlatformAdmin && <PlatformOnlyHint />}
                          </Label>
                          <Input
                            id="email"
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            disabled={!isPlatformAdmin}
                            placeholder="reservations@example.com"
                            className="bg-card border-border disabled:opacity-70"
                          />
                        </div>
                      </CardContent>
                    </Card>
                  )}
                  {savedLines.sales && (
                    <>
                      <Card className="border-border">
                        <CardHeader className="pb-4">
                          <CardTitle className="text-base">
                            Sales Email Sender
                          </CardTitle>
                          <CardDescription className="text-xs">
                            The name and address shown in the From line of sales
                            inquiry emails.
                          </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                          <div className="space-y-2">
                            <Label
                              htmlFor="salesSenderName"
                              className="text-xs text-muted-foreground"
                            >
                              Sales Sender Name
                              {!isPlatformAdmin && <PlatformOnlyHint />}
                            </Label>
                            <Input
                              id="salesSenderName"
                              value={salesSenderName}
                              onChange={(e) =>
                                setSalesSenderName(e.target.value)
                              }
                              disabled={!isPlatformAdmin}
                              placeholder="Hotel Group Sales"
                              className="bg-card border-border disabled:opacity-70"
                            />
                          </div>
                          <div className="space-y-2">
                            <Label
                              htmlFor="salesSenderEmail"
                              className="text-xs text-muted-foreground"
                            >
                              Sales Sender Email Address
                              {!isPlatformAdmin && <PlatformOnlyHint />}
                            </Label>
                            <Input
                              id="salesSenderEmail"
                              type="email"
                              value={salesSenderEmail}
                              onChange={(e) =>
                                setSalesSenderEmail(e.target.value)
                              }
                              disabled={!isPlatformAdmin}
                              placeholder="groups@example.com"
                              className="bg-card border-border disabled:opacity-70"
                            />
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            Use an address on a domain verified for sending
                            emails. Leave both fields blank to use the
                            reservations sender, or the platform default if no
                            reservations sender is set.
                          </p>
                          <p className="text-sm text-muted-foreground">
                            {salesSenderEmail.trim()
                              ? `Sending as ${composeEmailFrom(salesSenderName, salesSenderEmail)}`
                              : email.trim()
                                ? `Using reservations sender: ${composeEmailFrom(senderName, email)}`
                                : "Using the platform default sender"}
                          </p>
                          <Link
                            href="/agent-config#sales"
                            className="text-sm text-primary underline underline-offset-4"
                            onClick={(e) => {
                              if (!confirmDiscardUnsaved()) e.preventDefault()
                            }}
                          >
                            Manage inquiry email routing in Sales configuration
                            ↗
                          </Link>
                        </CardContent>
                      </Card>
                      <Card className="border-border">
                        <CardHeader className="pb-4">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                              <PhoneOff className="w-5 h-5 text-primary" />
                            </div>
                            <div>
                              <CardTitle className="text-base">
                                Caller ID exclusions
                              </CardTitle>
                              <CardDescription className="text-xs">
                                Your own numbers, never treated as a
                                caller&apos;s number
                              </CardDescription>
                            </div>
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-2">
                          <TagInput
                            id="ignoredNumbers"
                            label="Phone numbers"
                            hint="Type a number and press Enter. Calls forwarded from your phone system sometimes show your own number as the caller ID; add any such numbers here so they are never treated as a guest's callback number."
                            values={ignoredNumbers}
                            onChange={setIgnoredNumbers}
                            placeholder="(111) 222-3333"
                            max={MAX_IGNORED_NUMBERS}
                            noun="numbers"
                            inputType="tel"
                            validate={phoneProblem}
                          />
                          {!!detail?.sales_automatic_ignored_numbers
                            ?.length && (
                            <p className="text-[11px] text-muted-foreground">
                              Already ignored automatically:{" "}
                              {detail.sales_automatic_ignored_numbers.join(
                                ", ",
                              )}
                            </p>
                          )}
                        </CardContent>
                      </Card>
                    </>
                  )}
                </div>
              </TabsContent>
              {savedLines.sales && (
                <TabsContent {...tabContent("team")} className="space-y-6 data-[state=inactive]:hidden">
                  <Card className="border-border">
                    <CardHeader className="pb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                          <Users className="w-5 h-5 text-primary" />
                        </div>
                        <div>
                          <CardTitle className="text-base">
                            Sales follow-up team
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Names used to assign inquiry follow-up. Account
                            access is managed separately.
                          </CardDescription>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      <TagInput
                        id="salesRepNames"
                        label="Salesperson names"
                        hint="Type a name and press Enter. The sales notification email goes to a shared mailbox, so whoever follows up picks their name from this list on the “Log follow-up outcome” page — no sign-in needed — and the inquiry is assigned to them. Removing a name here never changes inquiries already logged against it."
                        values={salesRepNames}
                        onChange={setSalesRepNames}
                        placeholder="e.g. Bob Jackson"
                        max={MAX_SALES_REPS}
                        noun="names"
                        validate={(value) =>
                          value.length > MAX_SALES_REP_NAME
                            ? `Names can be at most ${MAX_SALES_REP_NAME} characters.`
                            : null
                        }
                      />
                    </CardContent>
                  </Card>
                  <Card className="border-border">
                    <CardHeader className="pb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                          <BellRing className="w-5 h-5 text-primary" />
                        </div>
                        <div>
                          <CardTitle className="text-base">
                            Follow-up reminders
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Email the inquiry&apos;s sales department when
                            nobody has logged a follow-up outcome.
                          </CardDescription>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {detail?.sales_follow_up_reminder_invalid && (
                        <StateNotice
                          tone="warning"
                          message="The saved reminder setting could not be read, so no reminders are going out. Review the values below and save to turn them back on."
                        />
                      )}
                      <div className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2">
                        <div className="space-y-0.5">
                          <Label htmlFor="followUpReminderEnabled" className="text-sm">
                            Send follow-up reminders
                          </Label>
                          <p className="text-[11px] text-muted-foreground">
                            Reminders stop as soon as any outcome is logged on
                            the inquiry.
                          </p>
                        </div>
                        <Switch
                          id="followUpReminderEnabled"
                          checked={followUpReminder.enabled}
                          onCheckedChange={(enabled) =>
                            setFollowUpReminder((current) => ({ ...current, enabled }))
                          }
                        />
                      </div>
                      {followUpReminder.enabled && (
                        <>
                          <div className="space-y-1.5">
                            <Label
                              htmlFor="followUpReminderFirst"
                              className="text-xs text-muted-foreground"
                            >
                              Hours before the first reminder
                            </Label>
                            <Input
                              id="followUpReminderFirst"
                              type="number"
                              inputMode="numeric"
                              className="w-32"
                              min={FIRST_REMINDER_HOURS.min}
                              max={FIRST_REMINDER_HOURS.max}
                              value={followUpReminder.first_after_hours || ""}
                              onChange={(e) =>
                                setFollowUpReminder((current) => ({
                                  ...current,
                                  first_after_hours: Number(e.target.value),
                                }))
                              }
                            />
                            <p className="text-[11px] text-muted-foreground">
                              Counted from when the inquiry arrived.
                            </p>
                          </div>
                          <div className="space-y-1.5">
                            <Label
                              htmlFor="followUpReminderRepeat"
                              className="text-xs text-muted-foreground"
                            >
                              How many reminders to send
                            </Label>
                            <OptionSelect
                              id="followUpReminderRepeat"
                              value={String(followUpReminder.max_reminders ?? "until")}
                              onValueChange={(count) =>
                                setFollowUpReminder((current) => ({
                                  ...current,
                                  max_reminders:
                                    count === "until"
                                      ? null
                                      : (Number(count) as 1 | 2 | 3),
                                }))
                              }
                              options={[
                                { value: "1", label: "1 reminder" },
                                { value: "2", label: "2 reminders" },
                                { value: "3", label: "3 reminders" },
                                {
                                  value: "until",
                                  label: "Keep reminding until the lead is updated",
                                },
                              ]}
                            />
                          </div>
                          {followUpReminder.max_reminders !== 1 && (
                            <div className="space-y-1.5">
                              <Label
                                htmlFor="followUpReminderEvery"
                                className="text-xs text-muted-foreground"
                              >
                                Hours between reminders
                              </Label>
                              <Input
                                id="followUpReminderEvery"
                                type="number"
                                inputMode="numeric"
                                className="w-32"
                                min={REPEAT_REMINDER_HOURS.min}
                                max={REPEAT_REMINDER_HOURS.max}
                                value={followUpReminder.repeat_every_hours || ""}
                                onChange={(e) =>
                                  setFollowUpReminder((current) => ({
                                    ...current,
                                    repeat_every_hours: Number(e.target.value),
                                  }))
                                }
                              />
                              <p className="text-[11px] text-muted-foreground">
                                At least 24 hours apart.
                              </p>
                            </div>
                          )}
                          {salesRepNames.length === 0 && (
                            <StateNotice
                              tone="warning"
                              message="No salesperson names are set above, so nobody can log an outcome from the emailed link. Until names are added, reminders link to the inquiry in the dashboard, which needs a sign-in."
                            />
                          )}
                        </>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>
              )}
              {isPlatformAdmin && (
                <TabsContent {...tabContent("advanced")} className="space-y-6 data-[state=inactive]:hidden">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Platform admin · Connections and activation
                  </p>
                  {hotelId && <SetupHealthCard hotelId={hotelId} />}
                  <Card className="border-border">
                    <CardHeader className="pb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                          <Layers className="w-5 h-5 text-primary" />
                        </div>
                        <div>
                          <CardTitle className="text-base">
                            Phone lines and agent mode
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Which phone lines this hotel uses, what the
                            reservations agent does, and whether sales intake
                            is active.
                          </CardDescription>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <Label
                        htmlFor="productLines"
                        className="text-xs text-muted-foreground"
                      >
                        Lines
                      </Label>
                      <OptionSelect
                        id="productLines"
                        value={productLines}
                        onValueChange={(v) => setProductLines(v as HotelLines)}
                        options={[
                          {
                            value: "reservations",
                            label: "Guest line only",
                          },
                          { value: "sales", label: "Sales line only" },
                          {
                            value: "both",
                            label: "Guest and sales lines",
                          },
                        ]}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Choose the lines available to this hotel. Disable sales
                        intake before removing the sales line.
                      </p>
                      {lineSetOf(productLines).reservations && (
                        <div className="space-y-2">
                          <Label
                            htmlFor="reservationsAgentMode"
                            className="text-xs text-muted-foreground"
                          >
                            Guest line agent
                          </Label>
                          <OptionSelect
                            id="reservationsAgentMode"
                            value={informationalOnly ? "informational" : "bookings"}
                            onValueChange={(v) =>
                              setInformationalOnly(v === "informational")
                            }
                            options={[
                              { value: "bookings", label: "Takes bookings" },
                              {
                                value: "informational",
                                label: "Informational only",
                              },
                            ]}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            {informationalOnly
                              ? "The agent answers questions from the knowledge base and transfers callers. It cannot check availability, book, change or cancel, and makes no PMS calls. Make sure a transfer department covers reservations."
                              : "The agent checks availability, quotes rates and sends booking links, plus any cancellations and changes set up for this hotel."}
                          </p>
                        </div>
                      )}
                      {/* Sales controls only matter when the hotel has a sales line.
                          Still shown while the line is on, so it can be switched
                          off before the sales line is removed. */}
                      {(lineSetOf(productLines).sales || salesLineEnabled) && (
                        <>
                          <div className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2">
                            <div className="space-y-0.5">
                              <Label htmlFor="salesLineEnabled" className="text-sm">
                                Sales line enabled
                              </Label>
                              <p className="text-[11px] text-muted-foreground">
                                When disabled, the agent cannot take new sales
                                inquiries.
                              </p>
                            </div>
                            <Switch
                              id="salesLineEnabled"
                              checked={salesLineEnabled}
                              onCheckedChange={setSalesLineEnabled}
                              disabled={
                                !salesLineEnabled &&
                                (!lineSetOf(productLines).sales ||
                                  !detail?.sales_departments?.some(
                                    (d) => d.to.length > 0,
                                  ) ||
                                  !salesAgentPhoneNumber.trim())
                              }
                            />
                          </div>
                          {/* Shown while the sales line is on, and also while the
                              saved setting is still on with the line paused:
                              switching this off is the only way to stop links
                              already sent, so it must stay reachable until then. */}
                          {(salesLineEnabled ||
                            (detail?.sales_recording_link_enabled ?? true)) && (
                            <div className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2">
                              <div className="space-y-0.5">
                                <Label htmlFor="salesRecordingLinkEnabled" className="text-sm">
                                  Link recordings in sales emails
                                </Label>
                                <p className="text-[11px] text-muted-foreground">
                                  Anyone with the email can play the call for 30 days
                                  without signing in. Turning this off stops links
                                  already sent.
                                </p>
                              </div>
                              <Switch
                                id="salesRecordingLinkEnabled"
                                checked={salesRecordingLinkEnabled}
                                onCheckedChange={setSalesRecordingLinkEnabled}
                              />
                            </div>
                          )}
                          {!salesLineEnabled && (
                            <p className="text-[11px] text-muted-foreground">
                              To enable sales, include Sales in Lines, set the sales
                              agent phone number below, and save at least one inquiry
                              email recipient in Agent Configuration → Sales.
                            </p>
                          )}
                          <Link
                            href="/agent-config#sales"
                            className="text-sm text-primary underline underline-offset-4"
                            onClick={(e) => {
                              if (!confirmDiscardUnsaved()) e.preventDefault()
                            }}
                          >
                            Configure sales inquiry recipients ↗
                          </Link>
                        </>
                      )}
                    </CardContent>
                  </Card>
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    {savedLines.reservations && (
                      <Card>
                        <CardHeader>
                          <CardTitle className="text-base">
                            Guest line phone connection
                          </CardTitle>
                        </CardHeader>
                        <CardContent>
                          {" "}
                          <div className="space-y-2">
                            <Label
                              htmlFor="agentPhoneNumber"
                              className="text-xs text-muted-foreground"
                            >
                              AI Agent Phone Number
                            </Label>
                            <Input
                              id="agentPhoneNumber"
                              type="tel"
                              value={agentPhoneNumber}
                              onChange={(e) =>
                                setAgentPhoneNumber(e.target.value)
                              }
                              placeholder="+14075551234"
                              className="bg-card border-border font-mono"
                            />
                            <p className="text-[11px] text-muted-foreground">
                              The number the AI agent answers for reservations,
                              in E.164. Calls to it come in through the LiveKit
                              SIP trunk and are matched to this hotel by the
                              number dialed, so it can belong to only one hotel.
                              It can differ from the guest-facing number when the
                              hotel forwards its own line here. Leave blank and no
                              calls reach this hotel&apos;s reservations agent.
                            </p>
                          </div>
                        </CardContent>
                      </Card>
                    )}
                    {(lineSetOf(productLines).sales || savedLines.sales) && (
                      <Card className="border-border">
                        <CardHeader className="pb-4">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                              <Megaphone className="w-5 h-5 text-primary" />
                            </div>
                            <div>
                              <CardTitle className="text-base">
                                Sales Intake Line
                              </CardTitle>
                              <CardDescription className="text-xs">
                                A second number the AI agent answers, taking sales
                                inquiries when the sales team doesn&apos;t answer
                              </CardDescription>
                            </div>
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-4">
                          <div className="space-y-2">
                            <Label
                              htmlFor="salesAgentPhoneNumber"
                              className="text-xs text-muted-foreground"
                            >
                              Sales AI Agent Phone Number
                            </Label>
                            <Input
                              id="salesAgentPhoneNumber"
                              type="tel"
                              value={salesAgentPhoneNumber}
                              onChange={(e) =>
                                setSalesAgentPhoneNumber(e.target.value)
                              }
                              placeholder="+14075551234"
                              className="bg-card border-border font-mono"
                            />
                            <p className="text-[11px] text-muted-foreground">
                              The number the sales department&apos;s phone system
                              forwards unanswered calls to, in E.164. It comes in
                              through the LiveKit SIP trunk like the reservations
                              number and must differ from it. The sales line can
                              only be switched on once this is set.
                            </p>
                          </div>
                        </CardContent>
                      </Card>
                    )}
                    {savedLines.sales && hotelId && detail && (
                      <LeadDeliveryCard
                        hotelId={hotelId}
                        saved={detail.lead_delivery ?? null}
                        onSaved={setDetail}
                      />
                    )}
                    {savedLines.reservations &&
                      detail?.pms_provider === "opera" &&
                      hotelId && <OperaCancellationCard hotelId={hotelId} />}
                    {savedLines.reservations &&
                      detail?.pms_provider === "opera" &&
                      hotelId && <OperaReservationChangeCard hotelId={hotelId} />}
                    {savedLines.reservations &&
                      detail?.pms_provider === "stayntouch" &&
                      hotelId && (
                        <StaynTouchCancellationCard hotelId={hotelId} />
                      )}
                    {savedLines.reservations &&
                      detail?.pms_provider === "cloudbeds" &&
                      hotelId && (
                        <CloudbedsCancellationCard hotelId={hotelId} />
                      )}
                    {savedLines.reservations &&
                      detail?.pms_provider === "cloudbeds" &&
                      hotelId && (
                        <CloudbedsReservationChangeCard hotelId={hotelId} />
                      )}
                  </div>
                </TabsContent>
              )}
            </Tabs>
          </fieldset>
        )}
      </main>
  )
}

function StateNotice({
  tone,
  message,
}: {
  tone: "muted" | "error" | "warning"
  message: string
}) {
  return (
    <div
      className={`rounded-md border px-3 py-2 text-sm ${
        tone === "error"
          ? "border-destructive/30 text-destructive"
          : tone === "warning"
            ? "border-amber-300 bg-amber-50 text-amber-900"
            : "border-border text-muted-foreground"
      }`}
    >
      {message}
    </div>
  )
}

"use client"

import { useState, useEffect, useMemo, useRef } from "react"
import {
  Building2,
  Key,
  Star,
  Waves,
  Heart,
  Car,
  PawPrint,
  UtensilsCrossed,
  CreditCard,
  MapPin,
  Sparkles,
  Mic,
  Accessibility,
  Search,
  SearchX,
  Check,
  ChevronRight,
  Plus,
  X,
  Globe,
  Bookmark,
  Tag,
  Pencil,
  Trash2,
  Dumbbell,
  Compass,
  Users,
  ExternalLink,
  AlertCircle,
  Loader2,
} from "lucide-react"
import { toast } from "sonner"
import { Input } from "@/components/ui/input"
import { OptionSelect } from "@/components/ui/option-select"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { ApiError } from "@/lib/api"

// ─── Confidence types ───
type ConfidenceLevel = "confirmed" | "likely" | "review" | "missing"

interface Field {
  key: string
  label: string
  value: string
  confidence: ConfidenceLevel
  source: string | null
  critical: boolean
  edited: boolean
  custom?: boolean
}

interface CatalogItem {
  id: string
  [key: string]: string | null
  conf: string
  src: string | null
}

interface CatalogSchema {
  key: string
  label: string
  flex: string
  type?: "boolean"
}

export interface Room {
  name: string
  desc: string
  conf: ConfidenceLevel
  src: string | null
  pmsCode: string
}

interface PoolCard {
  id: string
  name: string
  poolType: "outdoor" | "indoor" | "rooftop" | "heated" | "lap" | ""
  heated: boolean
  hours: string
  hotTub: boolean
  poolsideService: boolean
  poolBar: boolean
  cabanas: boolean
  cabanaSurcharge: string
  otherInfo: string
}

interface VenueCard {
  id: string
  name: string
  capacity: string
  description: string
}

export interface Section {
  id: string
  title: string
  fields?: Field[]
  generated?: boolean
  alwaysMissing?: boolean
  custom?: boolean
  // Catalog section support
  type?: "catalog" | "pool" | "venue"
  itemLabel?: string
  schema?: CatalogSchema[]
  items?: CatalogItem[]
  meta?: Field[]
  // Pool section support
  pools?: PoolCard[]
  // Venue section support
  venues?: VenueCard[]
}

export interface PropertyData {
  id: string
  pName: string
  pType: string
  sections: Section[]
  rooms: Room[]
  sources: Record<string, { count: number }>
  stats: {
    confirmed: number
    likely: number
    review: number
    missing: number
    critical: Field[]
    generatedCount: number
  }
  createdAt: Date
  updatedAt: Date
}

// ─── Constants ───
const SECTION_ICONS: Record<string, React.ReactNode> = {
  overview: <Building2 className="w-4 h-4" />,
  checkin: <Key className="w-4 h-4" />,
  inroom: <Star className="w-4 h-4" />,

  pool: <Waves className="w-4 h-4" />,
  spa: <Heart className="w-4 h-4" />,
  fitness: <Dumbbell className="w-4 h-4" />,
  activities: <Compass className="w-4 h-4" />,
  dining: <UtensilsCrossed className="w-4 h-4" />,
  conveniences: <Sparkles className="w-4 h-4" />,
  parking: <Car className="w-4 h-4" />,
  pets: <PawPrint className="w-4 h-4" />,
  accessibility: <Accessibility className="w-4 h-4" />,
  housekeeping: <Sparkles className="w-4 h-4" />,
  payment: <CreditCard className="w-4 h-4" />,
  events: <Users className="w-4 h-4" />,
  nearby: <MapPin className="w-4 h-4" />,
  otherAmenities: <Sparkles className="w-4 h-4" />,
  agent: <Mic className="w-4 h-4" />,
}

const SOURCE_ICONS: Record<string, React.ReactNode> = {
  website: <Globe className="w-3.5 h-3.5" />,
  google: <MapPin className="w-3.5 h-3.5" />,
  tripadvisor: <Bookmark className="w-3.5 h-3.5" />,
  ota: <Tag className="w-3.5 h-3.5" />,
}

const SOURCE_LABELS: Record<string, string> = {
  website: "Hotel Website",
  google: "Google Business",
  tripadvisor: "TripAdvisor",
  ota: "OTA Listings",
}

const CONF_CONFIG = {
  confirmed: { label: "Confirmed", variant: "default" as const, mark: "check" },
  likely: { label: "Likely", variant: "secondary" as const, mark: "~" },
  review: { label: "Review", variant: "outline" as const, mark: "!" },
  missing: { label: "Missing", variant: "destructive" as const, mark: "?" },
}

const SCAN_STEPS = [
  { label: "Searching for property", dur: 600 },
  { label: "Scraping hotel website", dur: 900 },
  { label: "Checking Google Business", dur: 700 },
  { label: "Scanning TripAdvisor", dur: 800 },
  { label: "Reading OTA listings", dur: 600 },
  { label: "Classifying property type", dur: 500 },
  { label: "Generating knowledge base", dur: 700 },
]

// ─── Default Sections Schema ───
export function defaultSections(): Section[] {
  const mk = (key: string, label: string, critical = false): Field => ({
    key, label, value: "", confidence: "missing", source: null, critical, edited: false,
  })
  
  return [
    { id: "overview", title: "Property Overview", fields: [
      mk("name", "Property Name", true),
      mk("brand", "Brand / Chain"),
      mk("type", "Property Type"),
      mk("setting", "Location Highlights"),
      mk("address", "Full Address", true),
      mk("phoneMain", "Hotel Front Desk", true),
      mk("phoneToll", "New Reservations Number"),
      mk("email", "Email"),
      mk("bookingUrl", "Booking URL", true),
      mk("giftCards", "Gift Cards URL"),
      mk("recognitions", "Recognitions / Awards"),
      mk("totalRooms", "Total Rooms"),
      mk("languages", "Languages Spoken"),
    ]},
    { id: "checkin", title: "Check-in & Check-out", fields: [
      mk("cin", "Check-In Time", true),
      mk("cout", "Check-Out Time", true),
      mk("earlyCin", "Early Check-In Policy"),
      mk("lateCout", "Late Check-Out Policy"),
      mk("minAge", "Minimum Check-In Age"),
      mk("ccPolicy", "Credit Card / ID Policy"),
    ]},
    { id: "inroom", title: "In-Room Amenities", fields: [
      mk("standard", "Standard Inclusions (every room)"),
      mk("selectRooms", "Available in Select Rooms"),
      mk("byRequest", "Available by Request"),
      mk("roomService", "Room Service Details"),
    ]},
    { id: "pool", title: "Pool & Outdoor", type: "pool",
      pools: [{ id: `pool_${Date.now()}`, name: "", poolType: "", heated: false, hours: "", hotTub: false, poolsideService: false, poolBar: false, cabanas: false, cabanaSurcharge: "", otherInfo: "" }],
      fields: [
        mk("outdoorSeating", "Outdoor Seating Areas"),
        mk("firePits", "Fire Pits"),
        mk("gardens", "Gardens / Grounds"),
        mk("otherOutdoor", "Other Outdoor Features"),
      ]
    },
    { id: "spa", title: "Spa & Wellness", fields: [
      mk("spaName", "Spa Name"),
      mk("spaPhone", "Direct Phone"),
      mk("spaEmail", "Email"),
      mk("spaHoursWeekday", "Hours (Weekday)"),
      mk("spaHoursWeekend", "Hours (Weekend)"),
      mk("spaPublic", "Open to Public?"),
      mk("spaBooking", "Booking URL"),
      mk("spaTreatments", "Treatment Types"),
      mk("spaSignature", "What Sets Us Apart"),
      mk("spaIncluded", "Amenities Included with Service"),
      mk("spaMenu", "Treatment Menu URL"),
    ]},
    { id: "fitness", title: "Fitness & Wellness Classes", fields: [
      mk("gymHours", "Fitness Center Hours"),
      mk("gymEquip", "Equipment"),
      mk("classes", "Class Types Offered"),
      mk("classCal", "Class Schedule URL"),
    ]},
    { id: "activities", title: "Hotel Activities", fields: [
      mk("summer", "Summer Activities"),
      mk("winter", "Winter Activities"),
      mk("yearRound", "Year-Round Activities"),
      mk("activityCal", "Activity Calendar URL"),
    ]},
    { id: "otherAmenities", title: "Other Amenities", fields: [
      mk("amenitiesDetails", "Amenities Details"),
    ]},
    { id: "dining", title: "On-Site Dining & Bars", type: "catalog",
      itemLabel: "Venue",
      schema: [
        { key: "name", label: "Venue Name", flex: "2 1 140px" },
        { key: "style", label: "Cuisine / Style", flex: "2 1 140px" },
        { key: "hours", label: "Hours / Season", flex: "1 1 120px" },
        { key: "bestKnownFor", label: "Best Known For", flex: "2 1 140px" },
        { key: "atmosphere", label: "Atmosphere", flex: "1 1 120px" },
        { key: "reservations", label: "Reservations Recommended", flex: "0 0 100px", type: "boolean" },
      ],
      items: [],
    },
    { id: "conveniences", title: "General Conveniences", fields: [
      mk("frontDesk", "Front Desk Hours"),
      mk("concierge", "Concierge Service"),
      mk("coffeeShop", "Coffee Shop / Cafe"),
      mk("waterStations", "Water Refill Stations"),
      mk("sustainability", "Sustainability Features"),
      mk("otherConveniences", "Other Conveniences"),
    ]},
    { id: "parking", title: "Parking & Transportation", fields: [
      mk("selfPark", "Self-Parking", true),
      mk("valet", "Valet (cost/hours)"),
      mk("evCharging", "EV Charging"),
      mk("shuttle", "Shuttle Service"),
      mk("airports", "Nearest Airports & Distances"),
      mk("rideshare", "Rideshare / Taxi / Rental"),
    ]},
    { id: "pets", title: "Pet Policy", fields: [
      mk("petsAllowed", "Pets Allowed", true),
      mk("petTypes", "Types Allowed"),
      mk("petWeight", "Weight Limit"),
      mk("petFee", "Fee Structure"),
      mk("petBooking", "Booking Process"),
      mk("petWelcome", "Welcome Package"),
      mk("petRestrictions", "Leash / Unattended / Restrictions"),
      mk("petDining", "Pets at Dining / Pool"),
      mk("petHousekeeping", "Housekeeping Rules"),
    ]},
    { id: "accessibility", title: "Accessibility", fields: [
      mk("adaRooms", "ADA Rooms Available?", true),
      mk("adaParking", "Accessible Parking"),
      mk("adaPublic", "Public Area Accessibility"),
      mk("adaUrl", "Accessibility Page URL"),
    ]},
    { id: "housekeeping", title: "Housekeeping & Services", fields: [
      mk("hkFreq", "Frequency"),
      mk("hkDryClean", "Dry Cleaning / Laundry"),
      mk("hkExtra", "Extra Service Requests"),
    ]},
    { id: "payment", title: "Payment & Booking Policies", fields: [
      mk("cards", "Accepted Cards"),
      mk("loyaltyBenefit", "Loyalty Booking Benefit"),
      mk("smoking", "Smoking Policy"),
    ]},
    { id: "events", title: "Meetings, Events & Weddings", type: "venue",
      venues: [{ id: `venue_${Date.now()}`, name: "", capacity: "", description: "" }],
      fields: [
      mk("buyout", "Full Property Buyout?"),
      mk("weddings", "Wedding Services"),
      mk("corporate", "Corporate Retreats"),
      mk("eventsContact", "Events Contact"),
    ]},
    { id: "nearby", title: "Nearby Attractions", fields: [
      mk("walking", "Walking Distance / On-Site"),
      mk("under5mi", "Under 5 Miles"),
      mk("fiveTo25", "5 - 25 Miles"),
      mk("regional", "25+ Miles (Regional)"),
    ]},
  ]
}

// Roll up confidence/source counts from sections so the header chips and
// "critical missing" warning stay in sync with the current data.
export function computeStats(sections: Section[]): PropertyData["stats"] {
  const allFields = sections.flatMap((s) => [
    ...(s.fields || []),
    ...(s.meta || []),
  ])
  return {
    confirmed: allFields.filter((f) => f.confidence === "confirmed").length,
    likely: allFields.filter((f) => f.confidence === "likely").length,
    review: allFields.filter((f) => f.confidence === "review").length,
    missing: allFields.filter((f) => f.confidence === "missing").length,
    critical: allFields.filter(
      (f) => f.confidence === "missing" && f.critical,
    ),
    generatedCount: sections.filter((s) => s.generated).length,
  }
}

// ─── Confidence Badge Component ───
function ConfidenceBadge({ level, small = false }: { level: ConfidenceLevel; small?: boolean }) {
  const config = CONF_CONFIG[level]
  if (!config) return null

  const variantClasses = {
    confirmed: "bg-emerald-100 text-emerald-700 border-emerald-200",
    likely: "bg-amber-100 text-amber-700 border-amber-200",
    review: "bg-orange-100 text-orange-700 border-orange-200",
    missing: "bg-red-100 text-red-700 border-red-200",
  }

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 font-semibold rounded border",
        variantClasses[level],
        small ? "text-[10px] px-1.5 py-0.5" : "text-[11px] px-2 py-0.5"
      )}
    >
      {level === "confirmed" && <Check className="w-2.5 h-2.5" />}
      {config.label}
    </span>
  )
}

// ─── Auto-fill Card ───
//
// Drives the 7-step animation from the real research request lifecycle.
// Steps 1→6 advance on a timer cascade; step 7 ("Generating knowledge
// base") is held until `onScrapeComplete` resolves so the UI never claims
// success ahead of the network. On rejection we drop into an error state
// and preserve the typed URL so the operator can retry.
// Cycling status messages shown while step 7 is held (LLM still working).
// Plausible-but-vague — true descriptions of what the model does over the
// full research run, even if the precise step at any given second isn't
// knowable without streaming progress from Anthropic.
const HOLD_MESSAGES = [
  "Compiling property overview…",
  "Cataloging dining venues…",
  "Verifying contact information…",
  "Mapping nearby attractions…",
  "Reading pet & accessibility policies…",
  "Identifying room types…",
  "Cross-referencing sources…",
  "Building structured knowledge base…",
  "Finalizing fields…",
]

function AutoFillCard({
  onScrapeComplete,
  hasData,
}: {
  onScrapeComplete: (query: string, signal?: AbortSignal) => Promise<void>
  hasData: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [url, setUrl] = useState("")
  const [scanning, setScanning] = useState(false)
  const [step, setStep] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [holdIdx, setHoldIdx] = useState(0)
  const abortRef = useRef<AbortController | null>(null)

  // Tick a 1-second elapsed counter while scanning so the operator sees
  // forward motion even when no other UI element is changing.
  useEffect(() => {
    if (!scanning) {
      setElapsed(0)
      return
    }
    const start = Date.now()
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(id)
  }, [scanning])

  // Once the cascade hits the held step (Generating knowledge base), cycle
  // through plausible status messages every 4s so the user sees ongoing
  // activity instead of a frozen header.
  useEffect(() => {
    if (!scanning || step <= SCAN_STEPS.length - 1) return
    setHoldIdx(0)
    const id = setInterval(
      () => setHoldIdx((i) => (i + 1) % HOLD_MESSAGES.length),
      4000,
    )
    return () => clearInterval(id)
  }, [scanning, step])

  const runScrape = async () => {
    const query = url.trim()
    if (!query) return
    setScanning(true)
    setStep(1)
    setError(null)

    // Advance through steps 2..7 over the cascade. Hold at 7 (Generating
    // knowledge base) until the response resolves; jump ahead if the
    // response beats the animation.
    const timers: ReturnType<typeof setTimeout>[] = []
    let total = 0
    for (let i = 0; i < SCAN_STEPS.length - 1; i++) {
      total += SCAN_STEPS[i].dur
      const next = i + 2
      timers.push(setTimeout(() => setStep(next), total))
    }
    const clearTimers = () => {
      for (const t of timers) clearTimeout(t)
      timers.length = 0
    }

    const controller = new AbortController()
    abortRef.current = controller

    try {
      await onScrapeComplete(query, controller.signal)
      clearTimers()
      // step > SCAN_STEPS.length renders all checkmarks complete.
      setStep(SCAN_STEPS.length + 1)
      await new Promise((r) => setTimeout(r, 400))
      setScanning(false)
      setExpanded(false)
      setUrl("")
      setStep(0)
    } catch (e) {
      clearTimers()
      // Operator-initiated cancel: silently reset, don't toast or surface
      // an error card. They know what they did.
      if (e instanceof DOMException && e.name === "AbortError") {
        setScanning(false)
        setStep(0)
        return
      }
      setScanning(false)
      setStep(0)
      const msg = formatScrapeError(e)
      setError(msg)
      toast.error(`Research failed: ${msg}`)
    } finally {
      abortRef.current = null
    }
  }

  const onAnalyze = () => {
    if (!url.trim()) return
    if (hasData) {
      setConfirming(true)
      return
    }
    void runScrape()
  }

  const onCancelScan = () => {
    abortRef.current?.abort()
  }

  // The held-step subtitle shows cycling messages; intermediate steps show
  // the current step label so the operator always sees what's happening.
  const heldStep = step > SCAN_STEPS.length - 1
  const subtitle = heldStep
    ? HOLD_MESSAGES[holdIdx]
    : SCAN_STEPS[Math.max(0, step - 1)]?.label ?? ""

  const scanningOverlay = (
    <Dialog
      open={scanning}
      onOpenChange={(open) => {
        // Block close-by-overlay/escape — only the explicit Cancel button
        // should abort an in-flight research run.
        if (!open) return
      }}
    >
      <DialogContent
        className="sm:max-w-2xl"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader className="min-w-0">
          <DialogTitle className="flex items-center gap-3 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-primary" />
            </span>
            <span className="truncate min-w-0" title={url}>
              Researching {shortenQuery(url)}
            </span>
          </DialogTitle>
          <DialogDescription
            key={subtitle}
            className="flex items-center gap-2 pt-1 text-sm animate-in fade-in duration-300"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin text-primary shrink-0" />
            <span className="truncate">{subtitle}</span>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums shrink-0">
              {elapsed}s
            </span>
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-7 gap-1.5 mt-2">
          {SCAN_STEPS.map((s, i) => {
            const active = step === i + 1
            const complete = step > i + 1
            return (
              <div
                key={i}
                className={cn(
                  "flex flex-col items-center gap-1.5 transition-opacity",
                  step >= i + 1 ? "opacity-100" : "opacity-30",
                )}
              >
                <div
                  className={cn(
                    "w-6 h-6 rounded-full border-2 flex items-center justify-center text-[10px] font-bold transition-colors",
                    complete
                      ? "bg-primary border-primary text-primary-foreground"
                      : active
                        ? "bg-primary/10 border-primary text-primary"
                        : "border-border text-muted-foreground",
                  )}
                >
                  {complete ? (
                    <Check className="w-3 h-3" />
                  ) : active ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    i + 1
                  )}
                </div>
                <div
                  className={cn(
                    "text-[10px] text-center leading-tight",
                    complete
                      ? "text-primary"
                      : active
                        ? "text-foreground font-medium"
                        : "text-muted-foreground",
                  )}
                >
                  {s.label}
                </div>
              </div>
            )
          })}
        </div>

        <div className="text-xs text-muted-foreground mt-2">
          This usually takes 30–90 seconds. The page is locked while the
          research runs to avoid losing your work.
        </div>

        <div className="flex justify-end pt-2">
          <Button variant="outline" size="sm" onClick={onCancelScan}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )

  if (error) {
    return (
      <Card className="mb-5 border-destructive">
        <CardContent className="p-4">
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-destructive/10 flex items-center justify-center shrink-0">
              <AlertCircle className="w-4 h-4 text-destructive" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-foreground">Research failed</div>
              <div className="text-xs text-muted-foreground mt-1 break-words">{error}</div>
            </div>
            <div className="flex gap-2 shrink-0">
              <Button size="sm" onClick={() => { setError(null); void runScrape() }}>Retry</Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => { setError(null); setUrl(""); setExpanded(false) }}
              >
                Cancel
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    )
  }

  return (
    <>
      <Card className={cn("mb-5 transition-colors", expanded && "border-primary")}>
        <CardContent className={cn("p-4", expanded && "pb-5")}>
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-foreground">
                {hasData ? "Re-scan from website" : "Auto-fill from website"}
              </div>
              <div className="text-xs text-muted-foreground">
                {hasData ? "Scan again to refresh data from public sources" : "Paste a hotel URL or name and AI will populate this knowledge base"}
              </div>
            </div>
            {!expanded && (
              <Button size="sm" onClick={() => setExpanded(true)} className="gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                {hasData ? "Re-scan" : "Auto-fill"}
              </Button>
            )}
          </div>
          {expanded && (
            <div className="mt-4 flex gap-2">
              <div className="flex-1 relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  className="pl-9"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="The Grand Ashmont Hotel at thegrandashmonthotel.com"
                  onKeyDown={(e) => e.key === "Enter" && onAnalyze()}
                  maxLength={2000}
                  autoFocus
                />
              </div>
              <Button onClick={onAnalyze} disabled={!url.trim()}>Analyze</Button>
              <Button variant="outline" onClick={() => { setExpanded(false); setUrl(""); }}>Cancel</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Re-scan from website?</AlertDialogTitle>
            <AlertDialogDescription>
              This replaces researched fields with fresh data. Any field you've manually edited will be kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirming(false); void runScrape() }}>
              Continue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {scanningOverlay}
    </>
  )
}

// Compress URLs to host+path so the scanning header doesn't blow out the
// card width when the operator pastes a long tracking-param URL. Plain
// names pass through unchanged.
function shortenQuery(q: string): string {
  const trimmed = q.trim()
  // The research query can be a URL followed by a free-text address
  // ("https://site.com/x  42 Main St, City 12345"). Only the URL token is
  // useful in the title — parsing the whole string would cram the address
  // into the pathname as a long %20-encoded blob.
  const first = trimmed.split(/\s+/)[0] ?? trimmed
  const candidate = /[./]/.test(first) ? first : trimmed
  try {
    const u = new URL(candidate.includes("://") ? candidate : `https://${candidate}`)
    const path = u.pathname === "/" ? "" : u.pathname
    return u.hostname + path
  } catch {
    return trimmed
  }
}

function formatScrapeError(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as { detail?: unknown } | undefined
    const detail = body?.detail
    if (typeof detail === "string") return detail
    // FastAPI 422 returns `detail` as an array of {type, loc, msg, ...}
    // Pydantic error objects. Surface the human-readable msg + loc so the
    // operator can see what failed without React crashing on raw objects.
    if (Array.isArray(detail)) {
      const msgs = detail
        .map((d) => {
          if (!d || typeof d !== "object") return null
          const obj = d as { msg?: unknown; loc?: unknown }
          const msg = typeof obj.msg === "string" ? obj.msg : null
          const loc = Array.isArray(obj.loc) ? obj.loc.join(".") : null
          if (msg && loc) return `${loc}: ${msg}`
          return msg
        })
        .filter((s): s is string => Boolean(s))
      if (msgs.length > 0) return msgs.join("; ")
    }
    if (detail !== undefined) {
      try {
        return JSON.stringify(detail)
      } catch {
        // fall through
      }
    }
    return `${e.status} ${e.message}`
  }
  return e instanceof Error ? e.message : String(e)
}


// ─── Knowledge Base Search ───
//
// Flat keyword scan over everything the editor holds: plain fields, catalog
// meta + items, pool cards, and venue cards. Each hit carries the DOM id of
// the row it lives in (`targetId`) so jumping to a result can scroll to and
// flash the exact row, plus the pool/venue id when that row starts collapsed.
interface SearchHit {
  sectionId: string
  sectionTitle: string
  targetId: string
  label: string
  value: string
  expandKind?: "pool" | "venue"
  expandId?: string
}

function textMatches(q: string, ...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => !!t && t.toLowerCase().includes(q))
}

function collectHits(sections: Section[], rawQuery: string): SearchHit[] {
  const q = rawQuery.toLowerCase()
  const hits: SearchHit[] = []

  for (const s of sections) {
    const push = (targetId: string, label: string, value: string, extra?: Pick<SearchHit, "expandKind" | "expandId">) =>
      hits.push({ sectionId: s.id, sectionTitle: s.title, targetId, label, value, ...extra })

    // Empty fields still match on their label — searching "pet fee" should
    // surface the field that's waiting to be filled in, not hide it.
    for (const f of s.fields || []) {
      if (textMatches(q, f.label, f.value)) push(`kb-${s.id}-${f.key}`, f.label, f.value)
    }
    for (const m of s.meta || []) {
      if (textMatches(q, m.label, m.value)) push(`kb-${s.id}-meta-${m.key}`, m.label, m.value)
    }

    if (s.type === "catalog") {
      for (const item of s.items || []) {
        for (const col of s.schema || []) {
          const val = item[col.key] || ""
          if (val && textMatches(q, col.label, val)) {
            push(`kb-${s.id}-item-${item.id}`, `${item.name || s.itemLabel || "Item"} · ${col.label}`, val)
          }
        }
      }
    }

    if (s.type === "pool") {
      for (const p of s.pools || []) {
        const features = [
          p.heated && "Heated",
          p.hotTub && "Hot Tub / Jacuzzi",
          p.poolsideService && "Poolside Service",
          p.poolBar && "Pool Bar",
          p.cabanas && "Cabanas",
        ]
          .filter(Boolean)
          .join(", ")
        const pairs: [string, string][] = [
          ["Name", p.name],
          ["Type", p.poolType],
          ["Hours & Seasonality", p.hours],
          ["Features", features],
          ["Cabana Surcharge", p.cabanaSurcharge],
          ["Other Pool Info", p.otherInfo],
        ]
        for (const [label, value] of pairs) {
          if (value && textMatches(q, label, value)) {
            push(`kb-${s.id}-pool-${p.id}`, `${p.name || "Untitled Pool"} · ${label}`, value, {
              expandKind: "pool",
              expandId: p.id,
            })
          }
        }
      }
    }

    if (s.type === "venue") {
      for (const v of s.venues || []) {
        const pairs: [string, string][] = [
          ["Venue Name", v.name],
          ["Capacity", v.capacity],
          ["Description", v.description],
        ]
        for (const [label, value] of pairs) {
          if (value && textMatches(q, label, value)) {
            push(`kb-${s.id}-venue-${v.id}`, `${v.name || "Untitled Venue"} · ${label}`, value, {
              expandKind: "venue",
              expandId: v.id,
            })
          }
        }
      }
    }
  }

  return hits
}

// Trim long values to a window around the first match so a paragraph-length
// description doesn't blow out the result row.
function makeSnippet(text: string, query: string, radius = 70): string {
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx < 0 || text.length <= radius * 2) return text
  const start = Math.max(0, idx - radius)
  const end = Math.min(text.length, idx + query.length + radius)
  return (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "")
}

function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>
  const lower = text.toLowerCase()
  const q = query.toLowerCase()
  const parts: React.ReactNode[] = []
  let i = 0
  for (;;) {
    const idx = lower.indexOf(q, i)
    if (idx === -1) {
      parts.push(text.slice(i))
      break
    }
    if (idx > i) parts.push(text.slice(i, idx))
    parts.push(
      <mark key={idx} className="bg-primary/15 text-primary rounded-sm px-0.5 font-medium">
        {text.slice(idx, idx + q.length)}
      </mark>,
    )
    i = idx + q.length
  }
  return <>{parts}</>
}

// ─── Knowledge Base Tab ───
export function KnowledgeBaseTab({
  data, 
  setData, 
  onScrapeComplete,
  focusSectionId,
}: { 
  data: PropertyData;
  setData: React.Dispatch<React.SetStateAction<PropertyData>>;
  onScrapeComplete: (query: string, signal?: AbortSignal) => Promise<void>
  // Section to open on arrival (the KB page's `?section=<id>`, e.g. from a
  // KB suggestion's "Add to knowledge base"). Unknown ids are ignored.
  focusSectionId?: string | null
}) {
  const [sections, setSections] = useState<Section[]>(data.sections)
  const [activeSec, setActiveSec] = useState(data.sections[0]?.id || "overview")
  const [editingField, setEditingField] = useState<string | null>(null)
  const [editValue, setEditValue] = useState("")
  // When Escape is used to bail out of an edit, blur fires next as the
  // textarea unmounts. This ref tells the blur handler to skip the auto-commit
  // for that one event so Escape acts as "discard typed value".
  const skipBlurRef = useRef(false)
  const [addingSec, setAddingSec] = useState(false)
  const [newSecTitle, setNewSecTitle] = useState("")

  // ── Keyword search state ──
  const [query, setQuery] = useState("")
  const [flashId, setFlashId] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const trimmedQuery = query.trim()
  const searching = trimmedQuery.length > 0

  const hits = useMemo(
    () => (searching ? collectHits(sections, trimmedQuery) : []),
    [sections, trimmedQuery, searching],
  )
  const hitsBySection = useMemo(() => {
    const m = new Map<string, SearchHit[]>()
    for (const h of hits) {
      const arr = m.get(h.sectionId)
      if (arr) arr.push(h)
      else m.set(h.sectionId, [h])
    }
    return m
  }, [hits])
  // Sections whose title matches show up in results even with no field hits,
  // so searching "spa" always surfaces the Spa section itself.
  const titleMatchIds = useMemo(() => {
    if (!searching) return new Set<string>()
    const q = trimmedQuery.toLowerCase()
    return new Set(sections.filter((s) => s.title.toLowerCase().includes(q)).map((s) => s.id))
  }, [sections, trimmedQuery, searching])
  const resultSections = searching
    ? sections.filter((s) => hitsBySection.has(s.id) || titleMatchIds.has(s.id))
    : []

  // ⌘K / Ctrl+K focuses the search box from anywhere on the tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // After a jump, wait a beat for the target section to render, then scroll
  // the flashed row into view; the highlight clears itself shortly after.
  useEffect(() => {
    if (!flashId) return
    const scroll = setTimeout(() => {
      document.getElementById(flashId)?.scrollIntoView({ behavior: "smooth", block: "center" })
    }, 80)
    const clear = setTimeout(() => setFlashId(null), 2200)
    return () => {
      clearTimeout(scroll)
      clearTimeout(clear)
    }
  }, [flashId])

  const flashCls = (id: string) =>
    flashId === id ? "bg-primary/10 ring-2 ring-primary/40 rounded-lg" : ""

  // Open the requested section once per requested id: select it, then reuse
  // the search jump's flash + scroll so the user sees where they landed.
  const focusedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusSectionId || focusedRef.current === focusSectionId) return
    if (!sections.some((s) => s.id === focusSectionId)) return
    focusedRef.current = focusSectionId
    setActiveSec(focusSectionId)
    setFlashId(`kb-section-${focusSectionId}`)
  }, [focusSectionId, sections])

  const jumpToHit = (hit: SearchHit) => {
    setActiveSec(hit.sectionId)
    if (hit.expandKind === "pool" && hit.expandId) {
      setExpandedPools((prev) => ({ ...prev, [hit.expandId!]: true }))
    }
    if (hit.expandKind === "venue" && hit.expandId) {
      setExpandedVenues((prev) => ({ ...prev, [hit.expandId!]: true }))
    }
    setQuery("")
    setFlashId(hit.targetId)
  }

  // Two-way sync between local `sections` state and parent `data.sections`.
  // Identity comparison on both sides keeps the round-trip from looping:
  // when one side writes through the other, both refs match and the
  // opposite effect no-ops on the next render.
  //
  // The previous "initialize once" pattern silently dropped parent updates
  // after mount — research (or any other parent-driven setData) populated
  // `data.sections` but the child's stale local copy kept rendering empty
  // fields. The mirror-image hazard: a subsequent local edit would then
  // push the stale snapshot back up, overwriting the research result.
  useEffect(() => {
    if (sections !== data.sections) {
      setSections(data.sections)
    }
    // We intentionally only react to data.sections changing; the inner
    // identity guard handles re-entry from our own up-sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.sections])

  useEffect(() => {
    if (sections !== data.sections) {
      setData((prev) =>
        prev.sections === sections ? prev : { ...prev, sections },
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections])

  const sec = sections.find((s) => s.id === activeSec)
  const hasData = !!data.pName

  const startEdit = (key: string, value: string) => {
    setEditingField(key)
    setEditValue(value)
  }

  const saveFieldEdit = (fieldKey: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec
          ? {
              ...s,
              fields: s.fields?.map((f) =>
                f.key === fieldKey
                  ? { ...f, value: editValue, confidence: editValue ? "confirmed" : "missing", edited: true, source: "manual" }
                  : f
              ),
            }
          : s
      )
    )
    setEditingField(null)
  }

  const updateCatalogItems = (items: CatalogItem[]) => {
    setSections((prev) =>
      prev.map((s) => (s.id === activeSec ? { ...s, items } : s))
    )
  }

  const updateCatalogMeta = (key: string, val: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec
          ? { ...s, meta: s.meta?.map((m) => (m.key === key ? { ...m, value: val, confidence: val ? "confirmed" : "missing", edited: true, source: "manual" } : m)) }
          : s
      )
    )
  }

  const addSection = () => {
    if (!newSecTitle.trim()) return
    const id = `c_${Date.now()}`
    setSections((prev) => [
      ...prev,
      {
        id,
        title: newSecTitle.trim(),
        custom: true,
        fields: [{ key: `${id}_1`, label: "Field 1", value: "", confidence: "missing", source: null, critical: false, edited: false, custom: true }],
      },
    ])
    setActiveSec(id)
    setNewSecTitle("")
    setAddingSec(false)
  }

  const addField = () => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec
          ? { ...s, fields: [...(s.fields || []), { key: `${activeSec}_${Date.now()}`, label: "New Field", value: "", confidence: "missing", source: null, critical: false, edited: false, custom: true }] }
          : s
      )
    )
  }

  const updateFieldLabel = (fieldKey: string, newLabel: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec
          ? { ...s, fields: s.fields?.map((f) => (f.key === fieldKey ? { ...f, label: newLabel } : f)) }
          : s
      )
    )
  }

  const deleteField = (fieldKey: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec
          ? { ...s, fields: s.fields?.filter((f) => f.key !== fieldKey) }
          : s
      )
    )
  }

  // Pool section helpers
  const [expandedPools, setExpandedPools] = useState<Record<string, boolean>>({})
  
  const updatePool = (poolId: string, updates: Partial<PoolCard>) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec && s.type === "pool"
          ? { ...s, pools: s.pools?.map((p) => (p.id === poolId ? { ...p, ...updates } : p)) }
          : s
      )
    )
  }

  const addPool = () => {
    const newPool: PoolCard = {
      id: `pool_${Date.now()}`,
      name: "",
      poolType: "",
      heated: false,
      hours: "",
      hotTub: false,
      poolsideService: false,
      poolBar: false,
      cabanas: false,
      cabanaSurcharge: "",
      otherInfo: "",
    }
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec && s.type === "pool"
          ? { ...s, pools: [...(s.pools || []), newPool] }
          : s
      )
    )
    setExpandedPools((prev) => ({ ...prev, [newPool.id]: true }))
  }

  const removePool = (poolId: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec && s.type === "pool"
          ? { ...s, pools: s.pools?.filter((p) => p.id !== poolId) }
          : s
      )
    )
  }

  const togglePoolExpanded = (poolId: string) => {
    setExpandedPools((prev) => ({ ...prev, [poolId]: !prev[poolId] }))
  }

  // Venue section helpers
  const [expandedVenues, setExpandedVenues] = useState<Record<string, boolean>>({})

  const updateVenue = (venueId: string, updates: Partial<VenueCard>) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec && s.type === "venue"
          ? { ...s, venues: s.venues?.map((v) => (v.id === venueId ? { ...v, ...updates } : v)) }
          : s
      )
    )
  }

  const addVenue = () => {
    const newVenue: VenueCard = {
      id: `venue_${Date.now()}`,
      name: "",
      capacity: "",
      description: "",
    }
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec && s.type === "venue"
          ? { ...s, venues: [...(s.venues || []), newVenue] }
          : s
      )
    )
    setExpandedVenues((prev) => ({ ...prev, [newVenue.id]: true }))
  }

  const removeVenue = (venueId: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === activeSec && s.type === "venue"
          ? { ...s, venues: s.venues?.filter((v) => v.id !== venueId) }
          : s
      )
    )
  }

  const toggleVenueExpanded = (venueId: string) => {
    setExpandedVenues((prev) => ({ ...prev, [venueId]: !prev[venueId] }))
  }

  const renderSecIcon = (s: Section) => {
    if (s.custom) return <Plus className="w-4 h-4" />
    return SECTION_ICONS[s.id] || <Building2 className="w-4 h-4" />
  }

  // Compute stats
  const allFields = sections.flatMap((s) => [...(s.fields || []), ...(s.meta || [])])
  const critMissing = allFields.filter((f) => f.confidence === "missing" && f.critical)

  return (
    <div className="kb-editor flex h-full flex-col lg:flex-row">
      {/* Section nav */}
      <div className="w-full shrink-0 p-4 pb-0 lg:w-56 lg:p-6 lg:pr-0 lg:overflow-y-auto flex flex-col">
        <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide mb-2.5">Sections</div>
        <div className="flex gap-2 overflow-x-auto pb-2 lg:block lg:flex-1 lg:pb-0">
          {sections.map((s) => {
            let miss = (s.fields || []).filter((f) => f.confidence === "missing").length
            if (s.meta) miss += s.meta.filter((m) => m.confidence === "missing").length
            const secHits = hitsBySection.get(s.id)?.length ?? 0
            const dimmed = searching && secHits === 0 && !titleMatchIds.has(s.id)
            return (
              <button
                key={s.id}
                onClick={() => {
                  setActiveSec(s.id)
                  if (searching) setQuery("")
                }}
                className={cn(
                  "w-auto shrink-0 lg:w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left text-sm transition-all mb-0.5",
                  activeSec === s.id ? "bg-primary/10 text-primary font-medium hover:bg-primary/15" : "text-muted-foreground hover:bg-primary/5 hover:text-foreground",
                  dimmed && "opacity-40"
                )}
              >
                <span className={activeSec === s.id ? "text-primary" : "text-muted-foreground/70"}>
                  {renderSecIcon(s)}
                </span>
                <span className="flex-1 truncate">{s.title}</span>
                {searching ? (
                  secHits > 0 && (
                    <span className="text-[10px] font-semibold text-primary bg-primary/10 px-1.5 py-0.5 rounded">{secHits}</span>
                  )
                ) : (
                  miss > 0 && (
                    <span className="text-[10px] font-semibold text-red-600 bg-red-100 px-1.5 py-0.5 rounded">{miss}</span>
                  )
                )}
              </button>
            )
          })}
        </div>

        {/* Add Section */}
        {addingSec ? (
          <div className="mt-3 pt-3 border-t border-border">
            <Input
              className="mb-2 text-sm"
              value={newSecTitle}
              onChange={(e) => setNewSecTitle(e.target.value)}
              placeholder="Section name"
              onKeyDown={(e) => e.key === "Enter" && addSection()}
              autoFocus
            />
            <div className="flex gap-2">
              <Button size="sm" className="flex-1" onClick={addSection}>Add</Button>
              <Button size="sm" variant="outline" onClick={() => { setAddingSec(false); setNewSecTitle(""); }}>Cancel</Button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setAddingSec(true)}
            className="mt-3 pt-3 border-t border-border flex items-center gap-2 text-sm text-primary hover:text-primary/80"
          >
            <Plus className="w-4 h-4" /> Add Section
          </button>
        )}

        {/* Critical Missing */}
        {critMissing.length > 0 && (
          <div className="mt-4 pt-4 border-t border-border">
            <div className="text-[11px] font-semibold text-red-600 uppercase tracking-wide mb-2">
              Critical Missing ({critMissing.length})
            </div>
            {critMissing.slice(0, 5).map((f) => (
              <div key={f.key} className="text-xs text-muted-foreground py-1">{f.label}</div>
            ))}
            {critMissing.length > 5 && (
              <div className="text-xs text-muted-foreground">+{critMissing.length - 5} more</div>
            )}
          </div>
        )}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1 p-4 lg:p-6 lg:overflow-y-auto">
        {/* Keyword search */}
        <div className="relative mb-5">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <Input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("")
                e.currentTarget.blur()
              }
            }}
            placeholder="Search the knowledge base…"
            className="pl-10 pr-16 h-10 bg-muted/40 focus-visible:bg-background transition-colors"
          />
          {query ? (
            <button
              onClick={() => setQuery("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <kbd className="absolute right-3 top-1/2 -translate-y-1/2 hidden sm:inline-flex items-center rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              ⌘K
            </kbd>
          )}
        </div>

        {searching ? (
          /* Search results */
          <div className="space-y-4 animate-in fade-in duration-200">
            <div className="flex items-center justify-between px-1">
              <div className="text-sm text-muted-foreground">
                {hits.length === 0 && resultSections.length === 0 ? (
                  <>No matches for <span className="font-medium text-foreground">“{trimmedQuery}”</span></>
                ) : (
                  <>
                    <span className="font-semibold text-foreground">{hits.length}</span>
                    {hits.length === 1 ? " match" : " matches"} across{" "}
                    <span className="font-semibold text-foreground">{resultSections.length}</span>
                    {resultSections.length === 1 ? " section" : " sections"}
                  </>
                )}
              </div>
              <button onClick={() => setQuery("")} className="text-xs font-medium text-primary hover:underline">
                Clear search
              </button>
            </div>

            {resultSections.length === 0 ? (
              <Card>
                <CardContent className="py-14 flex flex-col items-center text-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
                    <SearchX className="w-5 h-5 text-muted-foreground" />
                  </div>
                  <div className="text-sm font-medium text-foreground">Nothing found</div>
                  <div className="text-xs text-muted-foreground max-w-sm leading-relaxed">
                    Try a different keyword — search covers every section, field, dining venue, pool, and event space.
                  </div>
                </CardContent>
              </Card>
            ) : (
              resultSections.map((s) => {
                const secHits = hitsBySection.get(s.id) ?? []
                return (
                  <Card key={s.id} className="overflow-hidden py-0 gap-0">
                    <button
                      onClick={() => {
                        setActiveSec(s.id)
                        setQuery("")
                      }}
                      className="w-full flex items-center gap-2.5 px-5 py-3.5 bg-muted/40 hover:bg-muted/70 transition-colors text-left"
                    >
                      <span className="text-primary">{renderSecIcon(s)}</span>
                      <span className="text-sm font-semibold text-foreground flex-1">
                        <Highlighted text={s.title} query={trimmedQuery} />
                      </span>
                      {secHits.length > 0 && (
                        <Badge variant="secondary" className="text-[10px]">
                          {secHits.length} {secHits.length === 1 ? "match" : "matches"}
                        </Badge>
                      )}
                      <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    </button>
                    {secHits.length > 0 && (
                      <div className="divide-y divide-border border-t border-border">
                        {secHits.map((h) => (
                          <button
                            key={`${h.targetId}-${h.label}`}
                            onClick={() => jumpToHit(h)}
                            className="w-full flex items-start gap-3 px-5 py-3 text-left hover:bg-primary/5 transition-colors group"
                          >
                            <span className="w-44 shrink-0 text-sm font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                              <Highlighted text={h.label} query={trimmedQuery} />
                            </span>
                            <span className="flex-1 min-w-0 text-sm text-foreground leading-relaxed break-words">
                              {h.value ? (
                                <Highlighted text={makeSnippet(h.value, trimmedQuery)} query={trimmedQuery} />
                              ) : (
                                <span className="italic text-muted-foreground/60">Not filled in yet</span>
                              )}
                            </span>
                            <ChevronRight className="w-4 h-4 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity shrink-0 mt-0.5" />
                          </button>
                        ))}
                      </div>
                    )}
                  </Card>
                )
              })
            )}
          </div>
        ) : (
          <>
        {activeSec === "overview" && (
          <AutoFillCard onScrapeComplete={onScrapeComplete} hasData={hasData} />
        )}

        {sec && (
          <Card id={`kb-section-${sec.id}`} className={cn("scroll-mt-6 transition-all duration-500", flashId === `kb-section-${sec.id}` && "ring-2 ring-primary/40")}>
            <CardHeader className="pb-2">
              <div className="flex items-center gap-2">
                <span className="text-primary">{renderSecIcon(sec)}</span>
                <CardTitle className="text-lg">{sec.title}</CardTitle>
                {sec.custom && <Badge variant="secondary" className="text-[10px]">Custom</Badge>}
                {sec.type === "catalog" && <Badge variant="secondary" className="text-[10px]">Catalog</Badge>}
              </div>
            </CardHeader>
            <CardContent>
              {sec.type === "catalog" ? (
                /* Catalog Section */
                <div>
                  {/* Meta fields */}
                  {sec.meta && sec.meta.length > 0 && (
                    <div className="mb-5 pb-4 border-b border-border">
                      <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-3">Ordering Details</div>
                      {sec.meta.map((field) => {
                        const editing = editingField === `meta_${field.key}`
                        return (
                          <div key={field.key} id={`kb-${sec.id}-meta-${field.key}`} className={cn("flex items-start gap-3 py-2.5 border-b border-border last:border-0 transition-all duration-500", flashCls(`kb-${sec.id}-meta-${field.key}`))}>
                            <div className="w-40 shrink-0 pt-0.5">
                              <div className="text-sm font-medium text-muted-foreground">{field.label}</div>
                            </div>
                            <div className="flex-1 min-w-0">
                              {editing ? (
                                <Input
                                  className="flex-1"
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  autoFocus
                                  onBlur={() => {
                                    if (skipBlurRef.current) {
                                      skipBlurRef.current = false
                                      return
                                    }
                                    updateCatalogMeta(field.key, editValue)
                                    setEditingField(null)
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      updateCatalogMeta(field.key, editValue)
                                      setEditingField(null)
                                    }
                                    if (e.key === "Escape") {
                                      skipBlurRef.current = true
                                      setEditingField(null)
                                    }
                                  }}
                                />
                              ) : (
                                <div className="flex items-center gap-2 cursor-pointer min-h-[28px]" onClick={() => startEdit(`meta_${field.key}`, field.value)}>
                                  {field.value ? (
                                    <span className="text-sm text-foreground">{field.value}</span>
                                  ) : (
                                    <span className="text-sm text-muted-foreground/60 italic">Click to add...</span>
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="shrink-0 flex items-center gap-1.5">
                              <ConfidenceBadge level={field.confidence} />
                              {field.source && field.source !== "manual" && SOURCE_ICONS[field.source] && (
                                <span title={SOURCE_LABELS[field.source]} className="text-muted-foreground">
                                  {SOURCE_ICONS[field.source]}
                                </span>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* Catalog Items */}
                  <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-3">
                    {sec.itemLabel || "Items"} ({sec.items?.length || 0})
                  </div>
                  {(sec.items || []).map((item, i) => (
                    <div key={item.id} id={`kb-${sec.id}-item-${item.id}`} className={cn("bg-muted/50 border border-border rounded-lg p-4 mb-2.5 transition-all duration-500", flashId === `kb-${sec.id}-item-${item.id}` && "ring-2 ring-primary/40 bg-primary/10")}>
                      <div className="flex gap-2.5 items-end flex-wrap">
                        {(sec.schema || []).map((col) => (
                          <div key={col.key} style={{ flex: col.flex }} className="min-w-0">
                            <label className="text-[9px] font-semibold text-muted-foreground uppercase tracking-wide block mb-1 min-h-[24px] flex items-end">
                              {col.label}
                            </label>
                            <Input
                              value={item[col.key] || ""}
                              onChange={(e) => {
                                const next = [...(sec.items || [])]
                                next[i] = { ...next[i], [col.key]: e.target.value }
                                updateCatalogItems(next)
                              }}
                              placeholder={col.label}
                              className="text-sm"
                            />
                          </div>
                        ))}
                        <div className="flex items-center gap-1.5 pb-1.5">
                          {item.conf && item.name && <ConfidenceBadge level={item.conf as ConfidenceLevel} small />}
                          <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" onClick={() => {
                            updateCatalogItems((sec.items || []).filter((_, idx) => idx !== i))
                          }}>
                            <X className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                  <Button variant="outline" className="w-full border-dashed text-primary" onClick={() => {
                    const newItem: CatalogItem = { id: `item_${Date.now()}`, conf: "missing", src: null }
                    sec.schema?.forEach((col) => { newItem[col.key] = "" })
                    updateCatalogItems([...(sec.items || []), newItem])
                  }}>
                    <Plus className="w-4 h-4 mr-1.5" /> Add {sec.itemLabel || "Item"}
                  </Button>
                </div>
              ) : sec.type === "pool" ? (
                /* Pool Section */
                <div className="space-y-4">
                  {/* Pool Cards */}
                  <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-3">
                    Pools ({sec.pools?.length || 0})
                  </div>
                  {(sec.pools || []).map((pool) => {
                    const isExpanded = expandedPools[pool.id] !== false // Default expanded
                    return (
                      <div key={pool.id} id={`kb-${sec.id}-pool-${pool.id}`} className={cn("border border-border rounded-lg overflow-hidden transition-all duration-500", flashId === `kb-${sec.id}-pool-${pool.id}` && "ring-2 ring-primary/40")}>
                        {/* Pool Header */}
                        <div 
                          className="flex items-center justify-between px-4 py-3 bg-muted/50 cursor-pointer"
                          onClick={() => togglePoolExpanded(pool.id)}
                        >
                          <div className="flex items-center gap-2">
                            <ChevronRight className={cn("w-4 h-4 text-muted-foreground transition-transform", isExpanded && "rotate-90")} />
                            <span className="font-medium text-sm">{pool.name || "Untitled Pool"}</span>
                            {pool.poolType && (
                              <Badge variant="secondary" className="text-[10px] capitalize">{pool.poolType}</Badge>
                            )}
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-red-500"
                            onClick={(e) => { e.stopPropagation(); removePool(pool.id) }}
                          >
                            <X className="w-4 h-4" />
                          </Button>
                        </div>
                        {/* Pool Fields */}
                        {isExpanded && (
                          <div className="p-4 space-y-3">
                            {/* Name */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Name / Nickname</label>
                              <Input
                                value={pool.name}
                                onChange={(e) => updatePool(pool.id, { name: e.target.value })}
                                placeholder="e.g. Main Pool, Rooftop Pool"
                                className="flex-1"
                              />
                            </div>
                            {/* Type Dropdown */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Type</label>
                              <OptionSelect
                                value={pool.hotTub && pool.poolType === "lap" ? "" : pool.poolType}
                                onValueChange={(v) => updatePool(pool.id, { poolType: v as PoolCard["poolType"] })}
                                placeholder="Select type..."
                                className="flex-1"
                                options={[
                                  { value: "outdoor", label: "Outdoor" },
                                  { value: "indoor", label: "Indoor" },
                                  { value: "rooftop", label: "Rooftop" },
                                  ...(!pool.hotTub ? [{ value: "lap", label: "Lap Pool" }] : []),
                                ]}
                              />
                            </div>
                            {/* Heated Toggle */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Heated</label>
                              <button
                                onClick={() => updatePool(pool.id, { heated: !pool.heated })}
                                className={cn(
                                  "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                                  pool.heated ? "bg-primary" : "bg-muted border border-input"
                                )}
                              >
                                <span className={cn(
                                  "inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm",
                                  pool.heated ? "translate-x-6" : "translate-x-1"
                                )} />
                              </button>
                            </div>
                            {/* Hours */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Hours & Seasonality</label>
                              <Input
                                value={pool.hours}
                                onChange={(e) => updatePool(pool.id, { hours: e.target.value })}
                                placeholder="e.g. 6am-10pm, Seasonal (May-Sept)"
                                className="flex-1"
                              />
                            </div>
                            {/* Hot Tub Toggle */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Hot Tub / Jacuzzi</label>
                              <button
                                onClick={() => {
                                  const newHotTub = !pool.hotTub
                                  updatePool(pool.id, { 
                                    hotTub: newHotTub,
                                    ...(newHotTub && { heated: true })
                                  })
                                }}
                                className={cn(
                                  "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                                  pool.hotTub ? "bg-primary" : "bg-muted border border-input"
                                )}
                              >
                                <span className={cn(
                                  "inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm",
                                  pool.hotTub ? "translate-x-6" : "translate-x-1"
                                )} />
                              </button>
                            </div>
                            {/* Poolside Service Toggle */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Poolside Service</label>
                              <button
                                onClick={() => updatePool(pool.id, { poolsideService: !pool.poolsideService })}
                                className={cn(
                                  "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                                  pool.poolsideService ? "bg-primary" : "bg-muted border border-input"
                                )}
                              >
                                <span className={cn(
                                  "inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm",
                                  pool.poolsideService ? "translate-x-6" : "translate-x-1"
                                )} />
                              </button>
                            </div>
                            {/* Pool Bar Toggle */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Pool Bar</label>
                              <button
                                onClick={() => updatePool(pool.id, { poolBar: !pool.poolBar })}
                                className={cn(
                                  "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                                  pool.poolBar ? "bg-primary" : "bg-muted border border-input"
                                )}
                              >
                                <span className={cn(
                                  "inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm",
                                  pool.poolBar ? "translate-x-6" : "translate-x-1"
                                )} />
                              </button>
                            </div>
                            {/* Cabanas Toggle + Surcharge */}
                            <div className="flex items-start gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground pt-1">Cabanas</label>
                              <div className="flex-1 space-y-2">
                                <button
                                  onClick={() => updatePool(pool.id, { cabanas: !pool.cabanas })}
                                  className={cn(
                                    "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                                    pool.cabanas ? "bg-primary" : "bg-muted border border-input"
                                  )}
                                >
                                  <span className={cn(
                                    "inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm",
                                    pool.cabanas ? "translate-x-6" : "translate-x-1"
                                  )} />
                                </button>
                                {pool.cabanas && (
                                  <Input
                                    value={pool.cabanaSurcharge}
                                    onChange={(e) => updatePool(pool.id, { cabanaSurcharge: e.target.value })}
                                    placeholder="Surcharge details (optional)"
                                    className="text-sm"
                                  />
                                )}
                              </div>
                            </div>
                            {/* Other Info */}
                            <div className="flex items-start gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground pt-2">Other Pool Info</label>
                              <textarea
                                value={pool.otherInfo}
                                onChange={(e) => updatePool(pool.id, { otherInfo: e.target.value })}
                                placeholder="Any additional pool details..."
                                className="flex-1 min-h-[60px] px-3 py-2 text-sm border border-input rounded-md focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                  <Button variant="outline" className="w-full border-dashed text-primary" onClick={addPool}>
                    <Plus className="w-4 h-4 mr-1.5" /> Add Pool
                  </Button>

                  {/* Outdoor Spaces Card */}
                  <div className="mt-6 pt-6 border-t border-border">
                    <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-3">
                      Outdoor Spaces
                    </div>
                    {(sec.fields || []).map((field) => {
                      const editing = editingField === field.key
                      const editingLabel = editingField === `label_${field.key}`
                      return (
                        <div key={field.key} id={`kb-${sec.id}-${field.key}`} className={cn("flex items-start gap-3 py-3 border-b border-border last:border-0 transition-all duration-500", flashCls(`kb-${sec.id}-${field.key}`))}>
                          <div className="w-44 shrink-0 pt-0.5">
                            {field.custom && editingLabel ? (
                              <Input
                                className="text-sm h-7 px-2"
                                value={editValue}
                                onChange={(e) => setEditValue(e.target.value)}
                                onBlur={() => {
                                  if (editValue.trim()) updateFieldLabel(field.key, editValue.trim())
                                  setEditingField(null)
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    if (editValue.trim()) updateFieldLabel(field.key, editValue.trim())
                                    setEditingField(null)
                                  }
                                  if (e.key === "Escape") setEditingField(null)
                                }}
                                autoFocus
                              />
                            ) : (
                              <div 
                                className={cn("text-sm font-medium text-muted-foreground", field.custom && "cursor-pointer hover:text-foreground")}
                                onClick={() => field.custom && startEdit(`label_${field.key}`, field.label)}
                              >
                                {field.label}
                              </div>
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            {editing ? (
                              <textarea
                                className="flex-1 w-full min-h-[36px] px-3 py-2 text-sm border border-input rounded-md focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                                value={editValue}
                                onChange={(e) => setEditValue(e.target.value)}
                                autoFocus
                                onBlur={() => {
                                  if (skipBlurRef.current) {
                                    skipBlurRef.current = false
                                    return
                                  }
                                  saveFieldEdit(field.key)
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && e.metaKey) saveFieldEdit(field.key)
                                  if (e.key === "Escape") {
                                    skipBlurRef.current = true
                                    setEditingField(null)
                                  }
                                }}
                              />
                            ) : (
                              <div className="flex items-start gap-2 cursor-pointer min-h-[28px]" onClick={() => startEdit(field.key, field.value)}>
                                {field.value ? (
                                  <span className="text-sm text-foreground leading-relaxed break-words">{field.value}</span>
                                ) : (
                                  <span className="text-sm text-muted-foreground/60 italic">Click to add...</span>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="shrink-0 flex items-center gap-1.5 pt-0.5">
                            {field.value && <ConfidenceBadge level={field.confidence} />}
                            {field.source && field.source !== "manual" && SOURCE_ICONS[field.source] && (
                              <span title={SOURCE_LABELS[field.source]} className="text-muted-foreground">
                                {SOURCE_ICONS[field.source]}
                              </span>
                            )}
                            {field.custom && (
                              <Button 
                                variant="ghost" 
                                size="icon" 
                                className="h-6 w-6 text-muted-foreground hover:text-red-500" 
                                onClick={() => deleteField(field.key)}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    <Button variant="outline" className="w-full mt-3 border-dashed text-primary" onClick={addField}>
                      <Plus className="w-4 h-4 mr-1.5" /> Add Field
                    </Button>
                  </div>
                </div>
              ) : sec.type === "venue" ? (
                /* Venue Section */
                <div className="space-y-4">
                  {/* Venue Cards */}
                  <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-3">
                    Venues ({sec.venues?.length || 0})
                  </div>
                  {(sec.venues || []).map((venue) => {
                    const isExpanded = expandedVenues[venue.id] !== false // Default expanded
                    return (
                      <div key={venue.id} id={`kb-${sec.id}-venue-${venue.id}`} className={cn("border border-border rounded-lg overflow-hidden transition-all duration-500", flashId === `kb-${sec.id}-venue-${venue.id}` && "ring-2 ring-primary/40")}>
                        {/* Venue Header */}
                        <div 
                          className="flex items-center justify-between px-4 py-3 bg-muted/50 cursor-pointer"
                          onClick={() => toggleVenueExpanded(venue.id)}
                        >
                          <div className="flex items-center gap-2">
                            <ChevronRight className={cn("w-4 h-4 text-muted-foreground transition-transform", isExpanded && "rotate-90")} />
                            <span className="font-medium text-sm">{venue.name || "Untitled Venue"}</span>
                            {venue.capacity && (
                              <Badge variant="secondary" className="text-[10px]">{venue.capacity}</Badge>
                            )}
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-red-500"
                            onClick={(e) => { e.stopPropagation(); removeVenue(venue.id) }}
                          >
                            <X className="w-4 h-4" />
                          </Button>
                        </div>
                        {/* Venue Fields */}
                        {isExpanded && (
                          <div className="p-4 space-y-3">
                            {/* Name */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Venue Name</label>
                              <Input
                                value={venue.name}
                                onChange={(e) => updateVenue(venue.id, { name: e.target.value })}
                                placeholder="e.g. Event Barn, Lakeside Terrace"
                                className="flex-1"
                              />
                            </div>
                            {/* Capacity */}
                            <div className="flex items-center gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground">Capacity</label>
                              <Input
                                value={venue.capacity}
                                onChange={(e) => updateVenue(venue.id, { capacity: e.target.value })}
                                placeholder="e.g. Up to 200 guests"
                                className="flex-1"
                              />
                            </div>
                            {/* Description */}
                            <div className="flex items-start gap-3">
                              <label className="w-44 shrink-0 text-sm font-medium text-muted-foreground pt-2">Description</label>
                              <textarea
                                value={venue.description}
                                onChange={(e) => updateVenue(venue.id, { description: e.target.value })}
                                placeholder="Describe the venue, its features, and best uses..."
                                className="flex-1 min-h-[80px] px-3 py-2 text-sm border border-input rounded-md bg-background focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}

                  {/* Add Venue Button */}
                  <Button variant="outline" className="w-full border-dashed text-primary" onClick={addVenue}>
                    <Plus className="w-4 h-4 mr-1.5" /> Add Venue
                  </Button>

                  {/* Event Details */}
                  {(sec.fields && sec.fields.length > 0) && (
                    <div className="mt-6 pt-6 border-t border-border">
                      <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-3">
                        Event Details
                      </div>
                      {(sec.fields || []).map((field) => {
                        const editing = editingField === field.key
                        const editingLabel = editingField === `label_${field.key}`
                        return (
                          <div key={field.key} id={`kb-${sec.id}-${field.key}`} className={cn("flex items-start gap-3 py-3 border-b border-border last:border-0 transition-all duration-500", flashCls(`kb-${sec.id}-${field.key}`))}>
                            <div className="w-44 shrink-0 pt-0.5">
                              {field.custom && editingLabel ? (
                                <Input
                                  className="text-sm h-7 px-2"
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onBlur={() => {
                                    if (editValue.trim()) updateFieldLabel(field.key, editValue.trim())
                                    setEditingField(null)
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      if (editValue.trim()) updateFieldLabel(field.key, editValue.trim())
                                      setEditingField(null)
                                    }
                                    if (e.key === "Escape") setEditingField(null)
                                  }}
                                  autoFocus
                                />
                              ) : (
                                <div 
                                  className={cn("text-sm font-medium text-muted-foreground", field.custom && "cursor-pointer hover:text-foreground")}
                                  onClick={() => field.custom && startEdit(`label_${field.key}`, field.label)}
                                >
                                  {field.label}
                                </div>
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              {editing ? (
                                <textarea
                                  className="flex-1 w-full min-h-[36px] px-3 py-2 text-sm border border-input rounded-md focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  autoFocus
                                  onBlur={() => {
                                    if (skipBlurRef.current) {
                                      skipBlurRef.current = false
                                      return
                                    }
                                    saveFieldEdit(field.key)
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" && e.metaKey) saveFieldEdit(field.key)
                                    if (e.key === "Escape") {
                                      skipBlurRef.current = true
                                      setEditingField(null)
                                    }
                                  }}
                                />
                              ) : (
                                <div className="flex items-start gap-2 cursor-pointer min-h-[28px]" onClick={() => startEdit(field.key, field.value)}>
                                  {field.value ? (
                                    <span className="text-sm text-foreground leading-relaxed break-words">{field.value}</span>
                                  ) : (
                                    <span className="text-sm text-muted-foreground/60 italic">Click to add...</span>
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="shrink-0 flex items-center gap-1.5 pt-0.5">
                              {field.value && <ConfidenceBadge level={field.confidence} />}
                              {field.source && field.source !== "manual" && SOURCE_ICONS[field.source] && (
                                <span title={SOURCE_LABELS[field.source]} className="text-muted-foreground">
                                  {SOURCE_ICONS[field.source]}
                                </span>
                              )}
                              {field.custom && (
                                <Button 
                                  variant="ghost" 
                                  size="icon" 
                                  className="h-6 w-6 text-muted-foreground hover:text-red-500" 
                                  onClick={() => deleteField(field.key)}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>
                        )
                      })}
                      <Button variant="outline" className="w-full mt-3 border-dashed text-primary" onClick={addField}>
                        <Plus className="w-4 h-4 mr-1.5" /> Add Field
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                /* Standard Fields */
                <div>
                  {(sec.fields || []).map((field) => {
                    const editing = editingField === field.key
                    const editingLabel = editingField === `label_${field.key}`
                    return (
                      <div key={field.key} id={`kb-${sec.id}-${field.key}`} className={cn("flex items-start gap-3 py-3 border-b border-border last:border-0 transition-all duration-500", flashCls(`kb-${sec.id}-${field.key}`))}>
                        <div className="w-44 shrink-0 pt-0.5">
                          {field.custom && editingLabel ? (
                            <Input
                              className="text-sm h-7 px-2"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onBlur={() => {
                                if (editValue.trim()) updateFieldLabel(field.key, editValue.trim())
                                setEditingField(null)
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  if (editValue.trim()) updateFieldLabel(field.key, editValue.trim())
                                  setEditingField(null)
                                }
                                if (e.key === "Escape") setEditingField(null)
                              }}
                              autoFocus
                            />
                          ) : (
                            <div 
                              className={cn("text-sm font-medium text-muted-foreground", field.custom && "cursor-pointer hover:text-foreground")}
                              onClick={() => field.custom && startEdit(`label_${field.key}`, field.label)}
                            >
                              {field.label}
                              {field.custom && <Pencil className="w-3 h-3 inline ml-1.5 opacity-0 group-hover:opacity-100" />}
                            </div>
                          )}
                          {field.critical && <span className="text-[10px] text-red-600">Required</span>}
                        </div>
                        <div className="flex-1 min-w-0">
                          {editing ? (
                            <textarea
                              className="flex-1 w-full min-h-[36px] px-3 py-2 text-sm border border-input rounded-md focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              autoFocus
                              onBlur={() => {
                                if (skipBlurRef.current) {
                                  skipBlurRef.current = false
                                  return
                                }
                                saveFieldEdit(field.key)
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && e.metaKey) saveFieldEdit(field.key)
                                if (e.key === "Escape") {
                                  skipBlurRef.current = true
                                  setEditingField(null)
                                }
                              }}
                            />
                          ) : (
                            <div className="flex items-start gap-2 cursor-pointer min-h-[28px]" onClick={() => startEdit(field.key, field.value)}>
                              {field.value ? (
                                <span className="text-sm text-foreground leading-relaxed break-words flex items-center gap-1.5">
                                  {field.value}
                                  {looksLikeUrl(field.value) && <ExternalLink className="w-3 h-3 text-muted-foreground" />}
                                </span>
                              ) : (
                                <span className="text-sm text-muted-foreground/60 italic">Click to add...</span>
                              )}
                              {field.edited && <span className="text-[9px] font-semibold text-primary bg-primary/10 px-1.5 py-0.5 rounded shrink-0">Edited</span>}
                            </div>
                          )}
                        </div>
                        <div className="shrink-0 flex items-center gap-1.5 pt-0.5">
                          {field.value && <ConfidenceBadge level={field.confidence} />}
                          {field.source && field.source !== "manual" && SOURCE_ICONS[field.source] && (
                            <span title={SOURCE_LABELS[field.source]} className="text-muted-foreground">
                              {SOURCE_ICONS[field.source]}
                            </span>
                          )}
                          {field.custom && (
                            <Button 
                              variant="ghost" 
                              size="icon" 
                              className="h-6 w-6 text-muted-foreground hover:text-red-500" 
                              onClick={() => deleteField(field.key)}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  <Button variant="outline" className="w-full mt-3 border-dashed text-primary" onClick={addField}>
                    <Plus className="w-4 h-4 mr-1.5" /> Add Field
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
          </>
        )}
      </div>
    </div>
  )
}

// ─── URL helper ───
function looksLikeUrl(v: string): boolean {
  if (!v) return false
  const s = String(v).trim()
  return /^(https?:\/\/|www\.)\S+$/i.test(s) || /^[\w-]+\.[\w-]+\.[a-z]+(\/\S*)?$/i.test(s)
}

// ─── Empty Knowledge Base ───
export function emptyKnowledgeBase(): PropertyData {
  const now = new Date()
  return {
    id: `kb_${Date.now()}`,
    pName: "",
    pType: "",
    sections: defaultSections(),
    rooms: [{ name: "", desc: "", conf: "missing", src: null, pmsCode: "" }],
    sources: { website: { count: 0 }, google: { count: 0 }, tripadvisor: { count: 0 }, ota: { count: 0 } },
    stats: { confirmed: 0, likely: 0, review: 0, missing: 0, critical: [], generatedCount: 0 },
    createdAt: now,
    updatedAt: now,
  }
}

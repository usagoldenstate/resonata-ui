"use client"

import { useState, type ReactNode } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useClerk } from "@clerk/nextjs"
import useSWR from "swr"
import {
  LayoutDashboard,
  MessageSquareText,
  PhoneCall,
  Inbox,
  BarChart3,
  CircleSlash,
  DollarSign,
  HelpCircle,
  Building2,
  Lightbulb,
  Bed,
  Mic,
  Settings,
  Wrench,
  FlaskConical,
  LogOut,
  Menu,
  Search,
} from "lucide-react"

import { fetchKbSuggestionCounts } from "@/lib/api"
import { KB_SUGGESTIONS_ROUTE, kbSuggestionCountsKey } from "@/lib/kb-suggestions"
import { useCurrentUser } from "@/lib/current-user-context"
import { featureFlags } from "@/lib/env"
import { organizationScopeLabel, useHotel } from "@/lib/hotel-context"
import { lineRequiredFor, routeAvailable } from "@/lib/product-lines"
import { confirmDiscardUnsaved } from "@/lib/unsaved-guard"

import { BrandLogo } from "@/components/brand-logo"
import { Button } from "@/components/ui/button"
import { OptionSelect } from "@/components/ui/option-select"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"

// `badge` names a live count shown next to the label (resolved per render).
type NavItem = { label: string; href: string; icon: ReactNode; visible: boolean; badge?: "kbSuggestions" }
type NavSection = { label: string; items: NavItem[] }

const sections: NavSection[] = [
  {
    label: "Workspace",
    items: [
      { label: "Dashboard", href: "/", icon: <LayoutDashboard className="w-4 h-4" />, visible: featureFlags.showDashboard },
      { label: "Call Log", href: "/call-log", icon: <PhoneCall className="w-4 h-4" />, visible: true },
      { label: "Sales Inquiries", href: "/sales-inquiries", icon: <Inbox className="w-4 h-4" />, visible: true },
    ],
  },
  {
    label: "Reports",
    items: [
      { label: "Ask Insights", href: "/reporting/chat", icon: <MessageSquareText className="w-4 h-4" />, visible: featureFlags.showReporting && featureFlags.showReportingChat },
      { label: "Call Metrics", href: "/reporting/call-metrics", icon: <BarChart3 className="w-4 h-4" />, visible: featureFlags.showReporting },
      { label: "Not Booked Reasons", href: "/reporting/not-booked", icon: <CircleSlash className="w-4 h-4" />, visible: featureFlags.showReporting },
      { label: "Revenue", href: "/reporting/revenue", icon: <DollarSign className="w-4 h-4" />, visible: featureFlags.showReporting },
      { label: "FAQs", href: "/faqs", icon: <HelpCircle className="w-4 h-4" />, visible: true },
    ],
  },
  {
    label: "Agent",
    items: [
      { label: "Knowledge Base", href: "/knowledge-base", icon: <Building2 className="w-4 h-4" />, visible: true },
      { label: "KB Suggestions", href: KB_SUGGESTIONS_ROUTE, icon: <Lightbulb className="w-4 h-4" />, visible: true, badge: "kbSuggestions" },
      { label: "Room Mapping", href: "/room-mapping", icon: <Bed className="w-4 h-4" />, visible: true },
      { label: "Rate Mapping", href: "/rate-mapping", icon: <DollarSign className="w-4 h-4" />, visible: true },
      { label: "Agent Configuration", href: "/agent-config", icon: <Mic className="w-4 h-4" />, visible: true },
    ],
  },
]

function matchesPage(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(href + "/")
    || (href === "/reporting/call-metrics" && pathname === "/reporting/call-volume")
}

export function Sidebar() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [query, setQuery] = useState("")
  const router = useRouter()
  const pathname = usePathname()
  const { hotels, organizations, scope, setScope, loading, accessState, scopeLines, hotelId } = useHotel()
  // Items tied to one product line show only when the scope has that line
  // (the same rule the protected layout's page guard enforces). Until the
  // hotel list loads, line-specific items stay hidden rather than flashing a
  // reservations nav at a sales-only hotel.
  const lineVisible = (href: string) =>
    scopeLines ? routeAvailable(href, scopeLines) : lineRequiredFor(href) === null
  // Scope select value: "hotel:<id>" or "org:<id>".
  // Open KB suggestions for the selected hotel (single-hotel scope only — the
  // page itself is single-hotel). Shares its SWR key with the page, which
  // revalidates it after every status change.
  const kbSuggestionsVisible = Boolean(hotelId) && lineVisible(KB_SUGGESTIONS_ROUTE)
  const { data: kbCounts } = useSWR(
    kbSuggestionsVisible && hotelId ? kbSuggestionCountsKey(hotelId) : null,
    ([, hid]) => fetchKbSuggestionCounts({ hotel_id: hid }),
  )
  const badgeCount = (badge: NavItem["badge"]): number =>
    // Caller questions plus weekly website findings (first review excluded
    // by the backend).
    badge === "kbSuggestions" ? (kbCounts?.open ?? 0) + (kbCounts?.website_open ?? 0) : 0
  const scopeValue = scope ? (scope.kind === "hotel" ? `hotel:${scope.hotelId}` : `org:${scope.organizationId}`) : ""
  const independentHotels = hotels.filter((h) => !h.organization_id)
  const { isPlatformAdmin } = useCurrentUser()
  const { signOut } = useClerk()
  const groups: NavSection[] = [
    ...sections,
    {
      label: "Manage",
      items: [
        { label: "Settings", href: "/settings", icon: <Settings size={16} />, visible: true },
        { label: "Demo Hotels", href: "/demo-hotels", icon: <FlaskConical size={16} />, visible: isPlatformAdmin },
        { label: "Dev Pages", href: "/dev-pages", icon: <Wrench size={16} />, visible: isPlatformAdmin },
      ],
    },
  ]
  const available = groups.map(({ label, items }) => ({
    label,
    items: items.filter(item => item.visible && lineVisible(item.href) &&
      (item.href !== "/rate-mapping" || (isPlatformAdmin && hotels.some(h =>
        h.hotel_id === hotelId && ["cloudbeds", "opera"].includes(h.pms_provider))))),
  }))
  const pages = available.flatMap(section => section.items)
  const currentPageLabel = pages.find(item => matchesPage(pathname, item.href))?.label ?? "Workspace"
  const filter = query.trim().toLowerCase()
  const results = available.map(({ label, items }) => ({
    label,
    items: items.filter(item => (label + " " + item.label).toLowerCase().includes(filter)),
  })).filter(section => section.items.length)

  // Block in-app navigation when the current page reports unsaved edits.
  // Used on every <Link> click and the hotel select change handler.
  const prepareNavigation = () => {
    if (!confirmDiscardUnsaved()) return false
    setQuery("")
    setMobileOpen(false)
    return true
  }
  const guardedNav = (event: React.MouseEvent) => {
    if (!prepareNavigation()) event.preventDefault()
  }

  const navigation = (hotelSelectId: string) => (
    <div className="flex h-full min-h-0 flex-col">
      <div className="px-6 py-5">
        <Link href={pages[0]?.href ?? "/knowledge-base"} onClick={guardedNav} aria-label="Resonata home" className="inline-flex">
          <BrandLogo />
        </Link>
      </div>

      <div className="mx-4 mb-3 rounded-lg bg-muted/80 px-3 pt-2.5 pb-1">
        <label htmlFor={hotelSelectId} className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          <Building2 className="size-3" aria-hidden="true" /> {scope?.kind === "org" ? "Portfolio" : "Property"}
        </label>
        {loading ? (
          <div className="text-xs text-muted-foreground">Loading…</div>
        ) : accessState === "error" ? (
          <div className="text-xs text-destructive">Load failed</div>
        ) : accessState === "no-access" || hotels.length === 0 ? (
          <div className="text-xs text-muted-foreground">No hotels assigned</div>
        ) : (
          <OptionSelect
            id={hotelSelectId}
            value={scopeValue}
            onValueChange={(next) => {
              if (next === scopeValue) return
              // Refusing leaves `scope` untouched, so the controlled value
              // keeps showing the current selection.
              if (!confirmDiscardUnsaved()) return
              const sep = next.indexOf(":")
              const kind = next.slice(0, sep)
              const id = next.slice(sep + 1)
              setScope(kind === "org" ? { kind: "org", organizationId: id } : { kind: "hotel", hotelId: id })
            }}
            className="data-[size=default]:h-8 border-0 bg-transparent px-0 text-[13px] font-bold shadow-none hover:text-primary"
            groups={organizations.map((group) => ({
              label: group.display_name,
              options: [
                // The portfolio entry only once it spans two or more hotels
                // the user can see; "(N hotels)" is honest for a partial grant.
                ...(group.hotels.length >= 2
                  ? [{ value: `org:${group.organization_id}`, label: organizationScopeLabel(group) }]
                  : []),
                ...group.hotels.map((h) => ({ value: `hotel:${h.hotel_id}`, label: h.display_name })),
              ],
            }))}
            options={independentHotels.map((h) => ({ value: `hotel:${h.hotel_id}`, label: h.display_name }))}
          />
        )}
      </div>

      <label className="mx-4 mb-4 flex items-center gap-2 rounded-lg border bg-card px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
        <Search size={15} aria-hidden />
        <input
          type="search"
          aria-label="Find a page"
          placeholder="Find a page"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            const first = results[0]?.items[0]
            if (event.key === "Enter" && filter && first && prepareNavigation()) {
              router.push(first.href)
            }
            if (event.key === "Escape") setQuery("")
          }}
          className="h-9 min-w-0 flex-1 bg-transparent text-base md:text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
      </label>
      <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-3 pb-3">
        {!results.length && <p role="status" className="px-3 text-sm text-muted-foreground">No matching pages</p>}
        {results.map(section => (
          <div key={section.label} className="mb-4 last:mb-0">
            <h2 className="px-3 pb-1 text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted-foreground">
              {section.label}
            </h2>
            <ul className="space-y-0.5">
              {section.items.map(item => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={matchesPage(pathname, item.href) ? "page" : undefined}
                    onClick={guardedNav}
                    className="app-nav-link flex min-h-10 items-center gap-3 rounded-lg px-3 text-[13px] font-semibold text-sidebar-foreground hover:bg-muted md:min-h-9"
                  >
                    {item.icon}
                    <span className="flex-1 truncate">{item.label}</span>
                    {badgeCount(item.badge) > 0 && (
                      <span className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground" aria-label={`${badgeCount(item.badge)} open`}>
                        {badgeCount(item.badge)}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <button
          type="button"
          onClick={async () => {
            window.localStorage.removeItem("resonata.selected_hotel_id")
            window.localStorage.removeItem("resonata.hotel_scope")
            await signOut({ redirectUrl: "/sign-in" })
          }}
          className="w-full flex items-center gap-2.5 px-4 py-2 rounded-lg text-sm text-muted-foreground hover:text-sidebar-foreground hover:bg-muted/70 transition-colors"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          Sign out
        </button>
      </div>
    </div>
  )

  return (
    <>
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-sidebar-border/80 bg-sidebar md:flex">
        {navigation("desktop-hotel")}
      </aside>
      <div className="fixed inset-x-0 top-0 z-40 flex h-16 items-center gap-3 border-b bg-sidebar px-4 md:hidden">
        <Sheet open={mobileOpen} onOpenChange={open => { setMobileOpen(open); setQuery("") }}>
          <SheetTrigger asChild>
            <Button variant="outline" size="icon" aria-label="Open navigation"><Menu /></Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 gap-0 bg-sidebar" aria-describedby={undefined}>
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            {navigation("mobile-hotel")}
          </SheetContent>
        </Sheet>
        <BrandLogo className="!w-32" />
        <span className="ml-auto truncate text-xs text-muted-foreground">{currentPageLabel}</span>
      </div>
    </>
  )
}

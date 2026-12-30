"use client"

import { useEffect, useRef, useState } from "react"
import { RedirectToSignIn, useAuth, useClerk } from "@clerk/nextjs"
import { usePathname, useRouter } from "next/navigation"
import { SWRConfig } from "swr"

import { AppShellSkeleton } from "@/components/app-shell-skeleton"
import { SessionEndedDialog } from "@/components/session-ended-dialog"
import { SingleHotelRequired } from "@/components/single-hotel-required"
import { CurrentUserProvider } from "@/lib/current-user-context"
import { HotelProvider, useHotel } from "@/lib/hotel-context"
import { homeRouteFor, lineRequiredFor } from "@/lib/product-lines"
import { __setClerkTokenGetter, __setUnauthorizedHandler } from "@/lib/api"
import { forgetUnsaved, getUnsavedMessage } from "@/lib/unsaved-guard"

// Routes that render a whole organization at once (rows carry a hotel badge).
// Everything else works one hotel at a time and gets the shared "pick a hotel"
// prompt while the scope is an organization — including the dashboard, dev
// pages and any page added later.
const PORTFOLIO_ROUTES = new Set(["/call-log", "/sales-inquiries"])

function ScopeGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const { scope } = useHotel()
  if (scope?.kind === "org" && !PORTFOLIO_ROUTES.has(pathname)) {
    return <SingleHotelRequired />
  }
  return <>{children}</>
}

// Pages tied to one product line (reservation reports, room mapping, sales
// inquiries) are off-limits to a scope that doesn't have that line — hiding
// the nav item is not enough, since the page still opens by URL or bookmark.
// A blocked page redirects to the scope's home: sales inquiries for a
// sales-only hotel (which is also where its "/" lands), the dashboard
// otherwise. While the hotel list is still loading, a line-specific page shows
// the skeleton instead of briefly rendering reports a sales-only hotel never
// has.
function LineGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { scopeLines, loading } = useHotel()
  const needed = lineRequiredFor(pathname)
  const blocked = needed !== null && scopeLines !== null && !scopeLines[needed]
  const home = scopeLines ? homeRouteFor(scopeLines) : "/"
  useEffect(() => {
    if (blocked) router.replace(home)
  }, [blocked, home, router])
  if (blocked || (needed !== null && scopeLines === null && loading)) {
    return <AppShellSkeleton />
  }
  return <>{children}</>
}

function clearStoredScope() {
  window.localStorage.removeItem("resonata.selected_hotel_id")
  window.localStorage.removeItem("resonata.hotel_scope")
}

function ClerkTokenBridge({ onSessionEnded }: { onSessionEnded: (saving: boolean) => void }) {
  // ProtectedLayout renders this only after Clerk is loaded and the user is
  // signed in. The slot is written during render; React completes all renders
  // in the tree before any effects fire, so HotelProvider's effect cannot race
  // ahead of this bridge.
  const { getToken } = useAuth()
  const { signOut } = useClerk()
  __setClerkTokenGetter((options) => getToken(options))
  __setUnauthorizedHandler(async ({ saving }) => {
    // Signing out unmounts the page, so unsaved edits get the user's word first.
    if (getUnsavedMessage()) {
      onSessionEnded(saving)
      return
    }
    clearStoredScope()
    await signOut({ redirectUrl: "/sign-in" })
  })
  return null
}

export default function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn, userId, sessionId } = useAuth()
  const { signOut } = useClerk()
  // The user whose session ended with unsaved edits on screen, until they answer.
  const [endedFor, setEndedFor] = useState<string | null>(null)
  // Once signed in, a page with unsaved edits stays mounted when the session
  // ends, whoever notices first: the backend (a 401) or Clerk. It belongs to
  // this user: they find it as they left it when they sign in from another tab,
  // and anyone else gets a new page (the key below).
  const lastUserId = useRef<string | null>(null)
  if (isLoaded && isSignedIn) lastUserId.current = userId
  const owner = lastUserId.current
  const held = owner !== null && !isSignedIn && getUnsavedMessage() !== null
  // They chose to stay: background reads that are refused don't ask again, only
  // an attempt to save does. Until Clerk reports a session again.
  const stayed = useRef(false)
  useEffect(() => {
    if (isSignedIn) stayed.current = false
  }, [isSignedIn, sessionId])
  useEffect(() => {
    if (held && isLoaded && !stayed.current) setEndedFor(owner)
  }, [held, isLoaded, owner])

  const signInAgain = async () => {
    forgetUnsaved()
    setEndedFor(null)
    clearStoredScope()
    await signOut({ redirectUrl: "/sign-in" })
  }

  // Show the app's structure while Clerk's JS boots instead of a blank screen.
  if (!isLoaded && !held) return <AppShellSkeleton />
  if (!isSignedIn && !held) return <RedirectToSignIn />

  return (
    <SWRConfig
      key={owner}
      value={{
        // One user's loaded data is never shown to the next.
        provider: () => new Map(),
        // Revisiting a page repaints instantly from cache while this
        // refetches in the background, instead of every navigation
        // re-showing a spinner. A page that should also stay painted while a
        // filter changes uses useScopedSWR, which never carries data from one
        // hotel or record to another.
        revalidateOnFocus: true,
        // Rapid re-renders (e.g. two widgets requesting the same key) share
        // one request instead of hitting the backend twice.
        dedupingInterval: 15_000,
      }}
    >
      <ClerkTokenBridge
        onSessionEnded={(saving) => {
          if (saving || !stayed.current) setEndedFor(owner)
        }}
      />
      <SessionEndedDialog
        open={endedFor !== null && endedFor === owner}
        onStay={() => {
          stayed.current = true
          setEndedFor(null)
        }}
        onSignIn={() => void signInAgain()}
      />
      <CurrentUserProvider>
        <HotelProvider>
          <ScopeGate>
            <LineGate>{children}</LineGate>
          </ScopeGate>
        </HotelProvider>
      </CurrentUserProvider>
    </SWRConfig>
  )
}

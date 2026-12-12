"use client"

import { BrandLogo } from "@/components/brand-logo"
import { Skeleton } from "@/components/ui/skeleton"

// Static placeholder for the authenticated shell, shown while Clerk's JS is
// still loading and the real providers (hotel list, current user) haven't
// mounted yet. Rendering this instead of `null` means a hard load / refresh
// shows the app's structure — sidebar rail on the left, content column on the
// right — instead of a blank white screen. It deliberately depends on no
// context/hooks so it can render before any provider exists, and it mirrors the
// real layout's outer container (`min-h-screen bg-background flex`) and sidebar
// width (`w-64`) so the transition to the live UI doesn't shift.
export function AppShellSkeleton() {
  return (
    <div className="min-h-screen bg-background flex" aria-busy="true" aria-label="Loading">
      <aside className="hidden md:flex h-dvh w-64 shrink-0 bg-sidebar border-r border-sidebar-border flex-col">
        <div className="px-6 py-5">
          {/* Wordmark is cheap and stable, so show it for real rather than as a
              bar — it's the one bit of the shell that never changes. */}
          <BrandLogo />
        </div>

        <div className="px-4 pb-4">
          <Skeleton className="mb-1.5 h-2.5 w-10" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="mt-3 h-9 w-full" />
        </div>

        <div className="flex-1 overflow-hidden space-y-6 px-4 py-2">
          {[3, 4, 4, 1].map((count, section) => (
            <div key={section} className="space-y-1.5">
              <Skeleton className="mb-2 h-2.5 w-14" />
              {Array.from({ length: count }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          ))}
        </div>
      </aside>

      <main className="app-content flex-1 p-8">
        <div className="mb-8 space-y-2">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
        <div className="grid grid-cols-1 min-[1100px]:grid-cols-2 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-60 w-full rounded-2xl" />
          ))}
        </div>
      </main>
    </div>
  )
}

"use client"

// Each page renders its own sidebar, so a page that fails to render would take
// the navigation with it. The providers in layout.tsx stay mounted above this.

import { PageError } from "@/components/page-error"
import { Sidebar } from "@/components/sidebar"

export default function ProtectedError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="app-content flex flex-1 items-center justify-center p-8">
        <PageError onRetry={reset} />
      </main>
    </div>
  )
}

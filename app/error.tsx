"use client"

// Catches what the (protected) boundary can't: its own layout, the providers
// and the gates around the pages.

import { BrandLogo } from "@/components/brand-logo"
import { PageError } from "@/components/page-error"

export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-background p-8">
      <BrandLogo />
      <PageError onRetry={reset} title="Something went wrong" />
    </main>
  )
}

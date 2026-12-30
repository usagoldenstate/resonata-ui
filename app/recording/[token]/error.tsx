"use client"

import { BrandLogo } from "@/components/brand-logo"
import { PageError } from "@/components/page-error"

export default function RecordingError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-muted/30 p-8">
      <BrandLogo />
      <PageError
        onRetry={reset}
        title="Something went wrong"
        message="We couldn't show this recording. Please try again, or ask the hotel to send it again."
        support={false}
      />
    </main>
  )
}

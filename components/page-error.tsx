"use client"

// Shown by the error.tsx files when a page fails to render. It never prints the
// error or the address: the inquiry and recording URLs are their own
// authorization, and an error message can quote guest data.

import { AlertCircle } from "lucide-react"

import { Button } from "@/components/ui/button"
import { SUPPORT_CONTACT } from "@/components/hotel-access-state"

export function PageError({
  onRetry,
  title = "Something went wrong on this page",
  message = "Please try again. If it keeps happening, contact Resonata.",
  support = true,
}: {
  onRetry: () => void
  title?: string
  message?: string
  support?: boolean
}) {
  return (
    <div role="alert" className="max-w-sm text-center">
      <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-muted">
        <AlertCircle className="h-5 w-5 text-muted-foreground" />
      </div>
      <h1 className="text-base font-medium text-foreground">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{message}</p>
      <div className="mt-5 flex justify-center gap-2">
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
        {support && SUPPORT_CONTACT && (
          <Button asChild variant="ghost" size="sm">
            <a href={SUPPORT_CONTACT.href}>{SUPPORT_CONTACT.label}</a>
          </Button>
        )}
      </div>
    </div>
  )
}

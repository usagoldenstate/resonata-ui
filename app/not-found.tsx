import Link from "next/link"

import { BrandLogo } from "@/components/brand-logo"
import { Button } from "@/components/ui/button"

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-background p-8 text-center">
      <BrandLogo />
      <div className="max-w-sm">
        <h1 className="text-base font-medium text-foreground">This page doesn&apos;t exist</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The address may be mistyped, or the page may have moved.
        </p>
        <Button asChild variant="outline" size="sm" className="mt-5">
          <Link href="/">Go to the start page</Link>
        </Button>
      </div>
    </main>
  )
}

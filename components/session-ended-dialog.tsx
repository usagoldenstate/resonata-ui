"use client"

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

// Rendered by the protected layout, next to the page: the page stays mounted, with
// what was typed in it, until the user chooses to sign in.
export function SessionEndedDialog({
  open,
  onStay,
  onSignIn,
}: {
  open: boolean
  onStay: () => void
  onSignIn: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onStay() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Your session has ended</AlertDialogTitle>
          <AlertDialogDescription>
            You have unsaved changes on this page. They can&apos;t be saved until you sign in
            again, and signing in discards them. Stay here if you want to copy your work first.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Stay on this page</AlertDialogCancel>
          <AlertDialogAction onClick={onSignIn}>Sign in again</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

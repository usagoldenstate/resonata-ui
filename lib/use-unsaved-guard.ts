import { useEffect, useRef } from "react"

import { registerUnsavedGuard } from "@/lib/unsaved-guard"

/**
 * Asks before unsaved edits are dropped: `message` when moving inside the app
 * or switching hotels, the browser's own prompt when the tab closes.
 */
export function useUnsavedGuards(dirty: boolean, message: string) {
  const dirtyRef = useRef(dirty)
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])
  useEffect(() => {
    return registerUnsavedGuard(() => (dirtyRef.current ? message : null))
  }, [message])
  useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", handler)
    return () => window.removeEventListener("beforeunload", handler)
  }, [dirty])
}

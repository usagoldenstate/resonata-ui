import { useEffect, useRef } from "react"
import useSWR from "swr"
import type { Fetcher, Key, SWRConfiguration, SWRResponse } from "swr"

/**
 * useSWR that keeps the last loaded data on screen while the key changes
 * within one scope: the hotel ids, or the record, that the data belongs to.
 * A new scope starts empty. `isPrevious` is true while `data` is the kept
 * value rather than the current key's own.
 */
export function useScopedSWR<Data, SWRKey extends Key>(
  scope: string | null,
  key: SWRKey,
  fetcher: Fetcher<Data, SWRKey>,
  config?: SWRConfiguration<Data, unknown, Fetcher<Data, SWRKey>>,
): SWRResponse<Data, unknown> & { isPrevious: boolean } {
  const swr = useSWR<Data, unknown, SWRKey>(key, fetcher, { ...config, keepPreviousData: false })
  const loaded = useRef<{ scope: string; data: Data } | null>(null)
  const current = swr.data

  useEffect(() => {
    if (scope !== null && current !== undefined) loaded.current = { scope, data: current }
  }, [scope, current])

  const kept =
    current === undefined && scope !== null && loaded.current?.scope === scope
      ? loaded.current.data
      : undefined
  return { ...swr, data: current ?? kept, isPrevious: kept !== undefined }
}

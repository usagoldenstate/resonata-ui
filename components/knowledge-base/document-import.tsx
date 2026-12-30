"use client"

// "Add from document": upload PDF/DOCX files, read each one on the backend,
// then review every fact before it goes into the editor. Accepting only
// changes editor state; nothing is live until the operator clicks Save.

import { useAuth } from "@clerk/nextjs"
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { describeApiError } from "@/lib/api-error"
import {
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  AlertTriangle,
  Check,
  BookOpen,
  ChevronRight,
  FileUp,
  Pencil,
  FileText,
  Loader2,
  Upload,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { OptionSelect } from "@/components/ui/option-select"
import { Progress } from "@/components/ui/progress"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Textarea } from "@/components/ui/textarea"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import {
  applyDecisions,
  previewChanges,
  type PreviewGroup,
  buildReviewItems,
  defaultDecision,
  isBulkSelectable,
  documentConflict,
  needsVerification,
  proposedText,
  joinValues,
  willChange,
  type Candidate,
  type CellValue,
  type Choice,
  type Decision,
  type DocumentExtractResult,
  type FieldDecision,
  type FieldItem,
  type ReviewItem,
  type RowDecision,
  type RowItem,
} from "@/lib/kb-documents"
import { checkDocumentFile, extractDocument } from "@/lib/kb-document-upload"
import type { ResearchSection } from "@/lib/research"

type Job = {
  id: string
  fileName: string
  status: "waiting" | "reading" | "done" | "failed" | "cancelled"
  done: number
  total: number
  error?: string
  result?: DocumentExtractResult
}

const ACCEPT =
  ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"

const SingleDocument = createContext(false)

type DocumentImportProps = {
  hotelId: string
  sections: ResearchSection[]
  onApply: (next: ResearchSection[]) => void
  showCard: boolean
}

type ReviewPosition = { filter: "Changes" | "New" | "Additions" | "Conflicts" | "Verify" | "Unchanged"; top: number }

type Draft = {
  position?: ReviewPosition
  id: string
  jobs: Job[]
  decisions: Record<string, Decision>
  baseline: Record<string, string>
  selectedCount: number
}

// Recheck decisions against the current editor before resuming. A previously
// blank field may now have a value, or a row may have different editable cells.
function baselineOf(item: ReviewItem) {
  return JSON.stringify(item.kind === "field"
    ? [item.fieldKey, item.current, item.inMeta, item.candidates.map((c) => c.value)]
    : [item.existingId, item.cells.map((c) => [c.column, c.type, c.current, c.status, c.candidates.map((v) => v.value)])])
}

function resultsOf(jobs: Job[]) {
  return jobs.flatMap((j) => j.status === "done" && j.result
    ? [{ fileName: j.result.document_name || j.fileName, result: j.result }]
    : [])
}

function loadDrafts(prefix: string): Draft[] {
  const drafts: Draft[] = []
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (!key.startsWith(prefix)) continue
      try {
        const draft = JSON.parse(window.sessionStorage.getItem(key) ?? "null")
        if (draft?.id && prefix + draft.id === key && Array.isArray(draft.jobs) && draft.baseline && draft.decisions) {
          drafts.push(draft)
        }
      } catch {
        // A damaged entry must not prevent other drafts from loading.
      }
    }
  } catch {
    // Storage may be disabled. The review remains usable in memory.
  }
  return drafts
}

function removeDraft(key: string) {
  try {
    window.sessionStorage.removeItem(key)
  } catch {
    // Storage is unavailable.
  }
}

export function DocumentImport(props: DocumentImportProps) {
  const { sessionId } = useAuth()
  if (!sessionId) return null
  const storageKey = `resonata.document-drafts.v1.${sessionId}.${encodeURIComponent(props.hotelId)}:`
  return <ImportWorkspace key={storageKey} storageKey={storageKey} {...props} />
}

function ImportWorkspace({
  hotelId,
  sections,
  onApply,
  showCard,
  storageKey,
}: DocumentImportProps & { storageKey: string }) {
  const position = useRef<ReviewPosition | undefined>(undefined)
  const [paused, setPaused] = useState(() => loadDrafts(storageKey))
  const [activeId, setActiveId] = useState("")
  const [discardId, setDiscardId] = useState<string | null>(null)
  const [unsaved, setUnsaved] = useState<string[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [preview, setPreview] = useState<{
    original: ResearchSection[]
    next: ResearchSection[]
    groups: PreviewGroup[]
    internal: number
  } | null>(null)
  const [phase, setPhase] = useState<"closed" | "reading" | "review">("closed")
  const [running, setRunning] = useState(false)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  // Bumped on every new upload batch, hotel switch and unmount, so a late
  // response from an older batch is never applied.
  const runRef = useRef(0)

  // The keyed workspace unmounts on hotel or session changes.
  useEffect(() => () => {
    abortRef.current?.abort()
    runRef.current += 1
  }, [])

  const results = useMemo(() => resultsOf(jobs), [jobs])
  const items = useMemo(() => buildReviewItems(results, sections), [results, sections])
  const decisionOf = (item: ReviewItem) => decisions[item.id] ?? defaultDecision(item)
  const selectedCount = items.filter((i) => willChange(i, decisionOf(i))).length
  const actionable = items.filter((i) => i.status !== "same")

  // Persist completed extractions only. Raw files stay in the upload loop.
  const active = useMemo<Draft | null>(() => {
    if (!activeId || running || !results.length || !actionable.length) return null
    const baseline = Object.fromEntries(items.filter((i) => decisions[i.id]).map((i) => [i.id, baselineOf(i)]))
    return { id: activeId, jobs, decisions, baseline, selectedCount }
  }, [activeId, running, results.length, actionable.length, items, jobs, decisions, selectedCount])

  const persist = useCallback((draft: Draft) => {
    const key = storageKey + draft.id
    try {
      window.sessionStorage.setItem(key, JSON.stringify({ ...draft, position: position.current }))
      setUnsaved((ids) => ids.includes(draft.id) ? ids.filter((id) => id !== draft.id) : ids)
    } catch {
      // Keep other imports intact if this one exceeds the tab's storage quota.
      removeDraft(key)
      setUnsaved((ids) => ids.includes(draft.id) ? ids : [...ids, draft.id])
    }
  }, [storageKey])

  useEffect(() => {
    if (active) persist(active)
  }, [active, persist])

  const reset = () => {
    setPreview(null)
    setActiveId("")
    abortRef.current?.abort()
    abortRef.current = null
    runRef.current += 1
    setJobs([])
    setDecisions({})
    setPhase("closed")
    setRunning(false)
  }

  const start = async (files: File[]) => {
    if (files.length === 0) return
    const run = ++runRef.current
    const hotel = hotelId
    const template = sections
    const controller = new AbortController()
    abortRef.current = controller
    const list: Job[] = files.map((file, i) => {
      const problem = checkDocumentFile(file)
      return {
        id: `${run}_${i}`,
        fileName: file.name,
        status: problem ? "failed" : "waiting",
        done: 0,
        total: 0,
        error: problem ?? undefined,
      }
    })
    const update = (id: string, patch: Partial<Job>) => {
      if (run !== runRef.current) return
      setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)))
    }
    position.current = undefined
    setJobs(list)
    setActiveId(window.crypto.randomUUID())
    setDecisions({})
    setPhase("reading")
    setRunning(true)

    for (const [index, job] of list.entries()) {
      if (job.status !== "waiting") continue
      if (controller.signal.aborted || run !== runRef.current) break
      update(job.id, { status: "reading" })
      try {
        const result = await extractDocument(
          hotel,
          files[index],
          template,
          (done, total) => update(job.id, { done, total }),
          controller.signal,
        )
        update(job.id, { status: "done", result })
      } catch (e) {
        if (controller.signal.aborted) break
        update(job.id, { status: "failed", error: describeApiError(e) })
      }
    }
    if (run !== runRef.current) return
    if (controller.signal.aborted) {
      setJobs((prev) =>
        prev.map((j) =>
          j.status === "waiting" || j.status === "reading" ? { ...j, status: "cancelled" } : j,
        ),
      )
    }
    abortRef.current = null
    setRunning(false)
  }

  const pickFiles = (fileList: FileList | null) => {
    if (!fileList || running) return
    void start(Array.from(fileList))
  }

  const requestClose = () => {
    if (running) return
    if (active) {
      const draft = { ...active, position: position.current }
      persist(draft)
      setPaused((prev) => [draft, ...prev])
    } else if (activeId) {
      removeDraft(storageKey + activeId)
    }
    reset()
  }

  const resume = (draft: Draft) => {
    const current = buildReviewItems(resultsOf(draft.jobs), sections)
    const restored = Object.fromEntries(current
      .filter((item) => draft.baseline[item.id] === baselineOf(item))
      .map((item) => [item.id, draft.decisions[item.id]]))
    position.current = draft.position
    if (Object.keys(restored).length !== Object.keys(draft.decisions).length) {
      position.current = undefined
      toast.info("The knowledge base changed. Review the affected suggestions again.")
    }
    setPaused((prev) => prev.filter((d) => d.id !== draft.id))
    setActiveId(draft.id)
    setJobs(draft.jobs)
    setDecisions(restored)
    setPhase("review")
  }

  const setDecision = (item: ReviewItem, patch: Partial<FieldDecision> | Partial<RowDecision>) =>
    setDecisions((prev) => ({
      ...prev,
      [item.id]: { ...(prev[item.id] ?? defaultDecision(item)), ...patch } as Decision,
    }))

  const selectAllNew = (selected: boolean) =>
    setDecisions((prev) => {
      const next = { ...prev }
      for (const item of items) {
        if (isBulkSelectable(item)) {
          next[item.id] = { ...(prev[item.id] ?? defaultDecision(item)), selected } as Decision
        }
      }
      return next
    })

  const openPreview = () => {
    const full = Object.fromEntries(items.map((i) => [i.id, decisionOf(i)]))
    const { sections: next } = applyDecisions(sections, items, full)
    const groups = previewChanges(sections, next)
    if (!groups.length) {
      toast.info("Your selections leave the knowledge base unchanged.")
      return
    }
    const internal = items.filter((i) => i.internal && willChange(i, full[i.id])).length
    setPreview({ original: sections, next, groups, internal })
  }

  const accept = () => {
    if (!preview) return
    if (preview.original !== sections) {
      setPreview(null)
      toast.info("The knowledge base changed. Review your selections again.")
      return
    }
    onApply(preview.next)
    removeDraft(storageKey + activeId)
    toast.success("Changes applied to the editor. Click Save to make them live.")
    reset()
  }

  const doneCount = jobs.filter((j) => j.status === "done").length

  return (
    <>
      {showCard && paused.length > 0 && (
        <div className="mb-4 divide-y rounded-xl border bg-card">
          {paused.map((draft) => {
            const names = resultsOf(draft.jobs).map((r) => r.fileName).join(", ")
            return (
              <div key={draft.id} className="flex flex-wrap items-center gap-3 p-4">
                <div className="flex size-10 items-center justify-center rounded-xl bg-accent text-primary">
                  <FileText className="size-5" />
                </div>
                <div className="min-w-36 flex-1">
                  <div className="truncate text-sm font-semibold" title={names}>{names}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant="secondary">In progress</Badge>
                    {draft.selectedCount} selected · {unsaved.includes(draft.id) ? "This page only" : "Saved in this tab"}
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setDiscardId(draft.id)}>Discard</Button>
                  <Button size="sm" variant="outline" onClick={() => resume(draft)}>Resume review</Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {showCard && (
        <Card
          className={cn("mb-5 border-dashed py-0 transition-colors hover:border-primary/60", dragging && "border-primary bg-primary/5")}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            pickFiles(e.dataTransfer.files)
          }}
        >
          <CardContent className="p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="size-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                <FileUp className="size-5 text-primary" />
              </div>
              <div className="min-w-36 flex-1">
                <div className="text-sm font-semibold text-foreground">Import from documents</div>
                <div className="text-xs text-muted-foreground">
                  Drop PDF or DOCX files here · Up to 30 MB each
                </div>
              </div>
              <Button size="sm" className="gap-1.5" onClick={() => inputRef.current?.click()} disabled={running}>
                <Upload className="w-3.5 h-3.5" />
                Choose files
              </Button>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={ACCEPT}
                className="hidden"
                onChange={(e) => {
                  pickFiles(e.target.files)
                  e.target.value = ""
                }}
              />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Reading progress */}
      <Dialog key={phase === "closed" ? "idle" : "upload"} open={phase === "reading"} onOpenChange={(open) => !open && requestClose()}>
        <DialogContent className="max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto] bg-card sm:max-w-xl" showCloseButton={!running}>
          <DialogHeader>
            <DialogTitle>{running ? "Reading documents…" : doneCount ? "Ready for review" : "Upload unsuccessful"}</DialogTitle>
            <DialogDescription>
              {running
                ? "Keep this window open while we look for facts."
                : doneCount > 0
                  ? `${doneCount} of ${jobs.length} files read · ${actionable.length} suggested changes`
                  : "No facts could be read from these files."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-[50vh] overflow-y-auto">
            {jobs.map((job) => (
              <JobRow key={job.id} job={job} />
            ))}
          </div>
          <DialogFooter>
            {running ? (
              <Button variant="outline" onClick={() => abortRef.current?.abort()}>
                Cancel
              </Button>
            ) : (
              <>
                <Button variant="outline" onClick={requestClose}>
                  {active ? "Finish later" : "Close"}
                </Button>
                {doneCount > 0 && <Button onClick={() => setPhase("review")}>Review results</Button>}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Review */}
      <Dialog key={phase === "closed" ? "idle-review" : "review"} open={phase === "review"} onOpenChange={(open) => !open && requestClose()}>

        <DialogContent className="flex h-[calc(100dvh-1rem)] sm:h-[min(88dvh,800px)] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[min(94vw,920px)]">
          <DialogHeader className="flex-row items-center gap-3 bg-card px-4 py-4 pr-10 text-left sm:px-6 sm:pr-12">
            <div className="hidden size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-primary sm:flex">
              <FileText className="size-5" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-xl" aria-live="polite">
                {preview ? "Preview changes" : "Review suggestions"}
              </DialogTitle>
              <DialogDescription className="mt-1 truncate text-xs" title={results.map((r) => r.fileName).join(", ")}>
                {preview
                  ? `Knowledge Base · ${preview.groups.length} ${preview.groups.length === 1 ? "section" : "sections"} · ${selectedCount} selected`
                  : results.length === 1 ? results[0].fileName : `${results.length} documents`}
              </DialogDescription>
            </div>
          </DialogHeader>
          {preview ? (
            <PreviewBody groups={preview.groups} internal={preview.internal} />
          ) : (
            <SingleDocument.Provider value={results.length === 1}>
              <ReviewBody
                position={position}
                jobs={jobs}
                items={items}
                sections={sections}
                decisionOf={decisionOf}
                setDecision={setDecision}
                selectAllNew={selectAllNew}
              />
            </SingleDocument.Provider>
          )}
          <DialogFooter className="flex-wrap items-center border-t bg-card px-3 py-3 sm:justify-between sm:px-6">
            <span className="text-xs text-muted-foreground">
              {unsaved.includes(activeId) ? "Draft only available until you leave this page." : "Save in the editor to make changes live."}
            </span>
            {preview ? (
              <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-2">
                <Button variant="ghost" onClick={() => setPreview(null)}>
                  <ArrowLeft /> Back to review
                </Button>
                {/* The preview button occupied this spot. Ignore the second click of a double-click. */}
                <Button onClick={(event) => { if (event.detail < 2) accept() }}>Apply to editor</Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-2">
                <Button variant="ghost" onClick={requestClose}>{active ? "Finish later" : "Close"}</Button>
                <Button onClick={openPreview} disabled={selectedCount === 0}>
                  Preview changes <span aria-live="polite">({selectedCount})</span> <ArrowRight />
                </Button>
              </div>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={discardId !== null} onOpenChange={(open) => !open && setDiscardId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this import?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the suggestions and edits in this draft. Your knowledge base stays unchanged.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep draft</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (discardId) removeDraft(storageKey + discardId)
                setPaused((prev) => prev.filter((d) => d.id !== discardId))
                setDiscardId(null)
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function JobRow({ job }: { job: Job }) {
  const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex items-center gap-2 text-sm">
        {job.status === "reading" && <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" />}
        {job.status === "done" && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
        {job.status === "failed" && <AlertCircle className="w-4 h-4 text-destructive shrink-0" />}
        {(job.status === "waiting" || job.status === "cancelled") && (
          <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
        )}
        <span className="flex-1 min-w-0 truncate font-medium" title={job.fileName}>
          {job.fileName}
        </span>
        <span className="text-xs text-muted-foreground shrink-0">
          {job.status === "waiting" && "Waiting"}
          {job.status === "reading" && (job.total > 1 ? `Part ${Math.min(job.done + 1, job.total)} of ${job.total}` : "Reading")}
          {job.status === "done" &&
            `${job.result?.proposals.length ?? 0} ${job.result?.proposals.length === 1 ? "fact" : "facts"} found`}
          {job.status === "failed" && "Couldn't read"}
          {job.status === "cancelled" && "Cancelled"}
        </span>
      </div>
      {job.status === "reading" && job.total > 1 && <Progress value={pct} className="mt-2 h-1.5" />}
      {job.error && <p className="mt-1.5 text-xs text-destructive">{job.error}</p>}
      {job.result?.warnings.map((w) => (
        <p key={w} className="mt-1.5 flex gap-1.5 text-xs text-amber-700">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {w}
        </p>
      ))}
    </div>
  )
}

function PreviewBody({ groups, internal }: { groups: PreviewGroup[]; internal: number }) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { panel.current?.focus({ preventScroll: true }) }, [])
  return (
    <div
      ref={panel}
      tabIndex={0}
      aria-label="Knowledge Base changes"
      role="region"
      className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 [overflow-wrap:anywhere] sm:px-6 sm:py-5"
    >
      {internal > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {internal} selected {internal === 1 ? "item looks" : "items look"} internal. Confirm callers may hear these details.
        </p>
      )}
      {groups.map(({ id, title, changes }) => (
        <section key={id} className="space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <BookOpen className="size-4 text-muted-foreground" />
            {title}
          </h3>
          <div className="divide-y rounded-xl border bg-card shadow-xs">
            {changes.map(({ label, before, after }, index) => {
              const appended = !!before && after.startsWith(before) && after.length > before.length
              return (
                <div key={index} className="space-y-2 p-3 sm:p-4">
                  <h4 className="flex items-center gap-2 text-sm font-medium">
                    {label}
                    {!before && <Badge className="bg-emerald-50 text-emerald-800">New</Badge>}
                  </h4>
                  <div className="grid gap-2 text-sm sm:grid-cols-2">
                    <div className="min-w-0 rounded-lg bg-muted/65 p-3">
                      <div className="mb-1 text-xs font-semibold text-muted-foreground">Before</div>
                      {before ? <p className="whitespace-pre-wrap">{before}</p> : (
                        <span className="text-muted-foreground">No existing value</span>
                      )}
                    </div>
                    <div className="min-w-0 rounded-lg bg-emerald-50/75 p-3 dark:bg-emerald-950/30">
                      <div className="mb-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300">After</div>
                      <p className="whitespace-pre-wrap">
                        {appended ? (
                          <>{before}<strong className="font-semibold text-emerald-900 dark:text-emerald-200">{after.slice(before.length)}</strong></>
                        ) : after || "Empty"}
                      </p>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

function ReviewBody({
  position,
  jobs,
  items,
  sections,
  decisionOf,
  setDecision,
  selectAllNew,
}: {
  position: React.RefObject<ReviewPosition | undefined>
  selectAllNew: (selected: boolean) => void
  jobs: Job[]
  items: ReviewItem[]
  sections: ResearchSection[]
  decisionOf: (item: ReviewItem) => Decision
  setDecision: (item: ReviewItem, patch: Partial<FieldDecision> | Partial<RowDecision>) => void
}) {
  const problems = jobs.filter((j) => j.status === "failed" || (j.result?.warnings.length ?? 0) > 0)
  const changes = items.filter((i) => i.status !== "same")
  const unchanged = items.filter((i) => !i.internal && i.status === "same")
  const filters = {
    Changes: changes,
    New: changes.filter((i) => i.status === "new" && !documentConflict(i) && !isAddition(i)),
    Additions: changes.filter(isAddition),
    Conflicts: changes.filter((i) => documentConflict(i) || (i.status === "conflict" && !isAddition(i) && !needsVerification(i))),
    Verify: changes.filter((i) => needsVerification(i) || i.internal),
    Unchanged: unchanged,
  }
  const listRef = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState<keyof typeof filters>(() => {
    const saved = position.current?.filter
    return saved && filters[saved]?.length ? saved : changes.length ? "Changes" : "Unchanged"
  })
  useLayoutEffect(() => {
    if (listRef.current && position.current?.filter === filter) {
      listRef.current.scrollTop = position.current.top
    }
  }, [filter, position])
  const visible = filters[filter]
  const bulk = visible.filter(isBulkSelectable)
  const allSelected = bulk.every((i) => decisionOf(i).selected)
  // Include selections outside this filter in the final list preview.
  const previews = new Map<string, string>()
  for (const item of changes) {
    if (item.kind !== "field" || !item.additive) continue
    const decision = decisionOf(item) as FieldDecision
    if (!willChange(item, decision)) continue
    const key = destination(item)
    const current = previews.get(key) ?? item.current
    previews.set(key, proposedText({ ...item, current }, decision))
  }
  const guest = visible.filter((i) => !i.internal)
  const internal = visible.filter((i) => i.internal)
  const bySection = sections
    .map((s) => ({ section: s, items: guest.filter((i) => i.sectionId === s.id) }))
    .filter((g) => g.items.length > 0)
  const titleOf = (id: string) => sections.find((s) => s.id === id)?.title ?? id

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 border-b bg-card px-3 sm:px-6">
        <div role="group" aria-label="Filter suggestions" className="flex max-w-full flex-wrap gap-x-3 sm:gap-x-4">
          {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                if (key !== filter) position.current = { filter: key, top: 0 }
                setFilter(key)
              }}
              className={cn(
                "flex items-center gap-1.5 border-b-2 py-2.5 text-xs font-semibold outline-offset-[-3px] sm:text-sm",
                filter === key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {key}
              <span className={cn("rounded-md px-1.5 text-xs tabular-nums", filter === key ? "bg-accent" : "bg-muted")}>
                {filters[key].length}
              </span>
            </button>
          ))}
        </div>
        {bulk.length > 0 && (
          <button onClick={() => selectAllNew(!allSelected)} className="py-2 text-xs font-semibold text-primary hover:underline">
            {allSelected ? "Deselect" : "Select"} {bulk.length} new
          </button>
        )}
      </div>
      <div
        key={filter}
        ref={listRef}
        onScroll={(event) => { position.current = { filter, top: event.currentTarget.scrollTop } }}
        className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3 [overflow-wrap:anywhere] sm:px-6 sm:py-5"
      >
        {problems.length > 0 && (
          <div className="space-y-2">
            {problems.map((j) => (
              <div key={j.id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                <div className="font-semibold">{j.fileName}</div>
                {j.error && <div>{j.error}</div>}
                {j.result?.warnings.map((w) => <div key={w}>{w}</div>)}
              </div>
            ))}
          </div>
        )}

        {visible.length === 0 && (
          <div className="py-10 text-center text-sm text-muted-foreground">
            {items.length ? "No suggestions in this view." : "No facts found in these files."}
          </div>
        )}

        {bySection.map(({ section, items: secItems }) => {
          const open = secItems.filter((i) => i.status !== "same")
          const same = secItems.filter((i) => i.status === "same")
          return (
            <section key={section.id} className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{section.title}</h3>
              {open.map((item) => (
                <ItemCard key={item.id} item={item} previews={previews} decision={decisionOf(item)} setDecision={setDecision} />
              ))}
              {same.length > 0 && <SameList items={same} />}
            </section>
          )
        })}

        {internal.length > 0 && (
          <section className="space-y-3 rounded-lg border border-amber-300 bg-amber-50/60 p-3 sm:p-4">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
                <AlertTriangle className="w-4 h-4" />
                Looks internal ({internal.length})
              </h3>
              <p className="mt-1 text-xs text-amber-800">
                Only select details that callers may hear.
              </p>
            </div>
            {internal.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                previews={previews}
                sectionTitle={titleOf(item.sectionId)}
                decision={decisionOf(item)}
                setDecision={setDecision}
              />
            ))}
          </section>
        )}
      </div>
    </>
  )
}

function SameList({ items }: { items: ReviewItem[] }) {
  return (
    <ul className="divide-y rounded-xl border bg-card text-sm">
      {items.map((i) => (
        <li key={i.id} className="px-4 py-3">
          <span className="font-semibold">{i.kind === "field" ? i.label : i.name}</span>
          {i.kind === "field" && i.matchedLabel && i.matchedLabel !== i.label && (
            <span className="ml-2 text-xs text-muted-foreground">Already in {i.matchedLabel}</span>
          )}
          {i.kind === "field" && <p>{i.current}</p>}
          {(i.kind === "field" ? i.candidates : i.sources).map((c, index) => <SourceLine key={index} c={c} />)}
        </li>
      ))}
    </ul>
  )
}

function SourceLine({ c }: { c: Candidate }) {
  const single = useContext(SingleDocument)
  const citation = (
    <span className="flex min-w-0 items-center gap-1.5">
      <FileText className="size-3.5 shrink-0" />
      <span className="truncate" title={c.fileName}>{single && c.quote ? "Source quote" : c.fileName}</span>
      {c.location && <span className="shrink-0 max-w-[50%]">· {c.location}</span>}
    </span>
  )
  return (
    <div className="mt-2 min-w-0 text-xs text-muted-foreground">
      {c.quote ? (
        <details className="group/source">
          <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
            {citation}
            <ChevronRight className="size-3.5 shrink-0 transition-transform group-open/source:rotate-90" />
          </summary>
          <blockquote className="mt-2 border-l-2 border-primary/40 pl-3 leading-relaxed">“{c.quote}”</blockquote>
        </details>
      ) : citation}
      {c.citations?.map((source, index) => <SourceLine key={index} c={source} />)}
      {c.quoteVerified !== true && (
        <span className="mt-1 flex items-start gap-1 text-amber-800 dark:text-amber-300">
          <AlertTriangle className="size-3.5 shrink-0" />
          {c.quoteVerified === false ? "Quote not found. Check the document." : "Couldn’t verify the quote. Check the original page."}
        </span>
      )}
    </div>
  )
}

function isAddition(item: ReviewItem) {
  return item.kind === "field" && item.additive && !documentConflict(item)
}

function destination(item: FieldItem) {
  return JSON.stringify([item.sectionId, item.fieldKey, item.inMeta])
}

function ItemCard({
  item,
  previews,
  sectionTitle,
  decision,
  setDecision,
}: {
  item: ReviewItem
  previews: Map<string, string>
  sectionTitle?: string
  decision: Decision
  setDecision: (item: ReviewItem, patch: Partial<FieldDecision> | Partial<RowDecision>) => void
}) {
  const selected = willChange(item, decision)
  return (
    <div className={cn("rounded-xl border p-3 sm:p-4 bg-card shadow-xs", selected ? "border-primary ring-1 ring-primary/15" : "border-border")}>
      {item.kind === "field" ? (
        <FieldReview preview={previews.get(destination(item))} item={item} sectionTitle={sectionTitle} d={decision as FieldDecision} set={(p) => setDecision(item, p)} />
      ) : (
        <RowReview item={item} sectionTitle={sectionTitle} d={decision as RowDecision} set={(p) => setDecision(item, p)} />
      )}
      {item.internal && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {firstReason(item)} Callers could hear this if you add it.
        </p>
      )}
    </div>
  )
}

function firstReason(item: ReviewItem): string {
  const list = item.kind === "field" ? item.candidates : item.sources
  const reason = list.find((c) => c.internalReason)?.internalReason?.trim() ?? ""
  if (!reason) return ""
  return /[.!?]$/.test(reason) ? reason : `${reason}.`
}

function StatusBadge({ item }: { item: ReviewItem }) {
  if (documentConflict(item)) {
    return <Badge className="bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200">Document conflict</Badge>
  }
  if (needsVerification(item)) {
    return <Badge className="bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200">Verify</Badge>
  }
  if (isAddition(item)) {
    return <Badge className="bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200">Addition</Badge>
  }
  if (item.status === "conflict") {
    return <Badge className="bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200">Conflict</Badge>
  }
  const isNewField = item.kind === "field" && !item.fieldKey
  const isNewRow = item.kind === "row" && !item.existingId
  return (
    <Badge variant="secondary" className="bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
      {isNewField ? "New field" : isNewRow ? "New item" : "New"}
    </Badge>
  )
}

function ChoiceGroup({
  value,
  onChange,
  allowAppend = true,
}: {
  value: Choice
  onChange: (c: Choice) => void
  allowAppend?: boolean
}) {
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as Choice)} className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg bg-muted p-0.5">
      {(
        [
          ["keep", "Keep current"],
          ["replace", "Replace"],
          ...(allowAppend ? [["append", "Keep both"]] : []),
        ] as [Choice, string][]
      ).map(([v, label]) => (
        <label key={v} className={cn("relative flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring", value === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          <RadioGroupItem value={v} className="sr-only" />
          {value === v && <Check className="size-3.5 text-primary" />}
          {label}
        </label>
      ))}
    </RadioGroup>
  )
}

function Alternatives({
  candidates,
  pick,
  onPick,
}: {
  candidates: Candidate[]
  pick: number
  onPick: (i: number) => void
}) {
  const itemId = useId()
  if (candidates.length === 1) return <SourceLine c={candidates[0]} />
  return (
    <div className="mt-2">
      <p className="text-xs text-muted-foreground mb-1.5">Sources disagree. Choose one to use.</p>
      <RadioGroup aria-label="Document sources" value={pick < 0 ? "" : String(pick)} onValueChange={(v) => onPick(Number(v))} className="gap-2">
        {candidates.map((c, i) => (
          <div key={i} className="flex items-start gap-2 rounded-md border p-2">
            <RadioGroupItem id={itemId + i} value={String(i)} className="mt-0.5" />
            <div className="min-w-0">
              <label htmlFor={itemId + i} className="cursor-pointer text-sm">{displayValue(c.value)}</label>
              <SourceLine c={c} />
            </div>
          </div>
        ))}
      </RadioGroup>
    </div>
  )
}

function displayValue(v: CellValue | null | undefined): string {
  if (typeof v === "boolean") return v ? "Yes" : "No"
  return v ?? ""
}

function FieldReview({
  item,
  preview,
  sectionTitle,
  d,
  set,
}: {
  item: FieldItem
  preview?: string
  sectionTitle?: string
  d: FieldDecision
  set: (p: Partial<FieldDecision>) => void
}) {
  const multiple = documentConflict(item)
  const conflict = item.status === "conflict" && !item.additive && !multiple
  const title = item.subject || (item.fieldKey === "petFee" ? "Pet fee" : item.label)
  const [editing, setEditing] = useState(false)
  const edited = d.value !== String(item.candidates[d.pick]?.value ?? "")
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {!conflict && !multiple && (
          <Checkbox
            checked={d.selected}
            onCheckedChange={(v) => set({ selected: v === true })}
            aria-label={`Add ${title}`}
          />
        )}
        <h4 className="text-sm font-semibold">{title}</h4>
        {item.subject && <span className="text-xs text-muted-foreground">in {item.label}</span>}
        {sectionTitle && <span className="text-xs text-muted-foreground">in {sectionTitle}</span>}
        <StatusBadge item={item} />
        <button
          className="ml-auto flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary"
          aria-label={`${editing ? "Done editing" : "Edit"} ${title}`}
          onClick={() => setEditing(!editing)}
        >
          {editing ? <Check className="size-3.5" /> : <Pencil className="size-3.5" />}
          {editing ? "Done" : "Edit"}
        </button>
      </div>
      {item.scopeNote && <p className="text-xs text-amber-800 dark:text-amber-300">{item.scopeNote}</p>}
      <div className={cn("grid gap-2 text-sm", (conflict || (multiple && item.current)) && "sm:grid-cols-2")}>
        {(conflict || (multiple && item.current)) && (
          <div className="rounded-lg bg-muted/65 p-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <BookOpen className="size-3.5" /> Current knowledge base
            </div>
            <p className="whitespace-pre-wrap">{item.current}</p>
          </div>
        )}
        <div className={cn("min-w-0", conflict && "rounded-lg bg-blue-50/70 p-3 dark:bg-blue-950/40")}>
          {(conflict || edited) && (
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-blue-800 dark:text-blue-200">
              <FileText className="size-3.5" /> {edited ? "Your edit" : "Document suggestion"}
            </div>
          )}
          {editing ? (
            <Textarea
              autoFocus
              aria-label={`Suggestion for ${item.label}`}
              value={multiple && !d.selected ? "" : d.value}
              rows={2}
              className="min-h-0 rounded-lg text-sm"
              onChange={(e) => set({
                value: e.target.value,
                selected: !conflict || d.mode !== "keep",
                ...(multiple ? { mode: item.additive ? "append" : "replace" } : {}),
              })}
            />
          ) : multiple && (!edited || !d.selected) ? null : (
            <p className="whitespace-pre-wrap">{d.value.trim() || "Enter a value to apply this suggestion."}</p>
          )}
          <Alternatives
            candidates={item.candidates}
            pick={multiple && (!d.selected || edited) ? -1 : d.pick}
            onPick={(i) => {
              setEditing(false)
              set({ pick: i, value: String(item.candidates[i].value), mode: item.additive ? "append" : "replace", selected: true })
            }}
          />
        </div>
      </div>
      {multiple && (
        <button
          className={cn("flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium", !d.selected && "bg-muted")}
          aria-pressed={!d.selected}
          onClick={() => {
            setEditing(false)
            set({ selected: false, mode: "keep" })
          }}
        >
          {!d.selected && <Check className="size-3.5" />}
          {item.current ? "Keep current" : "Skip this fact"}
        </button>
      )}
      {conflict && (
        <ChoiceGroup
          value={d.mode}
          onChange={(mode) => set({ mode, selected: mode !== "keep" })}
        />
      )}
      {item.additive && (item.current || preview) && (
        <details className="rounded-lg bg-muted/60 px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium">
            {preview ? "Preview combined list" : "View existing list"} · Existing entries stay
          </summary>
          <p className="mt-2 whitespace-pre-wrap text-sm">{preview ?? item.current}</p>
        </details>
      )}
      {!item.additive && d.selected && d.mode === "append" && d.value.trim() && (
        <p className="text-sm"><strong>Combined text</strong> · {proposedText(item, d)}</p>
      )}
    </div>
  )
}

function RowReview({
  item,
  sectionTitle,
  d,
  set,
}: {
  item: RowItem
  sectionTitle?: string
  d: RowDecision
  set: (p: Partial<RowDecision>) => void
}) {
  const setCell = (column: string, patch: Partial<RowDecision["cells"][string]>) =>
    set({ selected: true, cells: { ...d.cells, [column]: { ...d.cells[column], ...patch } } })
  const cells = item.cells.filter((c) => c.status !== "same")
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox
        className="mt-0.5"
        checked={d.selected}
        onCheckedChange={(v) => set({ selected: v === true })}
        aria-label={`Add ${item.name}`}
      />
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {item.existingId ? (
            <span className="text-sm font-medium">{item.name}</span>
          ) : (
            <Input
              value={d.name}
              onChange={(e) => set({ name: e.target.value, selected: true })}
              className="h-8 max-w-xs text-sm font-medium"
              aria-label="Name"
            />
          )}
          {sectionTitle && <span className="text-xs text-muted-foreground">in {sectionTitle}</span>}
          <StatusBadge item={item} />
        </div>
        {item.sources.map((c, i) => (
          <SourceLine key={i} c={c} />
        ))}
        {cells.length > 0 && (
          <div className="mt-2 space-y-2">
            {cells.map((cell) => {
              const cd = d.cells[cell.column]
              return (
                <div key={cell.column} className="grid gap-1.5 sm:grid-cols-[10rem_1fr] sm:items-start">
                  <div className="text-xs font-medium text-muted-foreground pt-1.5">{cell.label}</div>
                  <div className="space-y-1.5 min-w-0">
                    {cell.status === "conflict" && (
                      <div className="text-xs text-muted-foreground">
                        Knowledge base · <span className="text-foreground">{displayValue(cell.current)}</span>
                      </div>
                    )}
                    {cell.candidates.length > 1 && (
                      <Alternatives
                        candidates={cell.candidates}
                        pick={cd.mode === "keep" ? -1 : cd.pick}
                        onPick={(i) => setCell(cell.column, { pick: i, value: cell.candidates[i].value, mode: "replace" })}
                      />
                    )}
                    {(cell.candidates.length === 1 || cd.mode !== "keep") && (
                      <>
                        <div className="text-xs font-medium text-blue-800 dark:text-blue-200">
                          {cd.value === cell.candidates[cd.pick].value ? "Document suggestion" : "Your edit"}
                        </div>
                        <CellEditor cell={cell} value={cd.value} onChange={(value) => setCell(cell.column, { value })} />
                      </>
                    )}
                    {cd.mode === "append" && (
                      <p className="text-xs">Combined text · {joinValues(displayValue(cell.current), displayValue(cd.value))}</p>
                    )}
                    {cell.candidates.length > 1 && cell.status === "conflict" ? (
                      <Button variant="outline" size="sm" onClick={() => setCell(cell.column, { mode: "keep" })}>Keep current</Button>
                    ) : cell.status === "conflict" && (
                      <ChoiceGroup
                        value={cd.mode}
                        allowAppend={cell.type === "text"}
                        onChange={(mode) => setCell(cell.column, { mode })}
                      />
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function CellEditor({
  cell,
  value,
  onChange,
}: {
  cell: RowItem["cells"][number]
  value: CellValue
  onChange: (v: CellValue) => void
}) {
  if (cell.type === "boolean") {
    return (
      <OptionSelect
        value={value ? "yes" : "no"}
        onValueChange={(v) => onChange(v === "yes")}
        options={[
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ]}
        className="h-8 w-28"
      />
    )
  }
  if (cell.type === "poolType") {
    return (
      <OptionSelect
        value={String(value)}
        onValueChange={onChange}
        options={["outdoor", "indoor", "rooftop", "heated", "lap"].map((t) => ({
          value: t,
          label: t.charAt(0).toUpperCase() + t.slice(1),
        }))}
        className="h-8 w-36"
      />
    )
  }
  return <Textarea aria-label={cell.label} rows={1} value={String(value)} onChange={(e) => onChange(e.target.value)} className="min-h-0 rounded-lg text-sm" />
}

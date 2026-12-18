"use client"

// "Add from document": upload PDF/DOCX files, read each one on the backend,
// then review every fact before it goes into the editor. Accepting only
// changes editor state; nothing is live until the operator clicks Save.

import { useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronRight,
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
  buildReviewItems,
  defaultDecision,
  isBulkSelectable,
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
  file: File
  status: "waiting" | "reading" | "done" | "failed" | "cancelled"
  done: number
  total: number
  error?: string
  result?: DocumentExtractResult
}

const ACCEPT =
  ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"

export function DocumentImport({
  hotelId,
  sections,
  onApply,
  showCard,
}: {
  hotelId: string
  sections: ResearchSection[]
  onApply: (next: ResearchSection[]) => void
  showCard: boolean
}) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [phase, setPhase] = useState<"closed" | "reading" | "review">("closed")
  const [running, setRunning] = useState(false)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  // Bumped on every new upload batch, hotel switch and unmount, so a late
  // response from an older batch is never applied.
  const runRef = useRef(0)
  const [batchHotel, setBatchHotel] = useState<string | null>(null)

  // Switching hotel or leaving the page stops the uploads and drops results.
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      runRef.current += 1
      setJobs([])
      setDecisions({})
      setPhase("closed")
      setRunning(false)
      setConfirmDiscard(false)
    }
  }, [hotelId])

  const results = useMemo(
    () =>
      jobs
        .filter((j) => j.status === "done" && j.result)
        .map((j) => ({ fileName: j.result!.document_name || j.file.name, result: j.result! })),
    [jobs],
  )
  const items = useMemo(() => buildReviewItems(results, sections), [results, sections])
  const decisionOf = (item: ReviewItem) => decisions[item.id] ?? defaultDecision(item)
  const selectedCount = items.filter((i) => willChange(i, decisionOf(i))).length
  const actionable = items.filter((i) => i.status !== "same")

  const reset = () => {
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
        file,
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
    setJobs(list)
    setBatchHotel(hotel)
    setDecisions({})
    setPhase("reading")
    setRunning(true)

    for (const job of list) {
      if (job.status !== "waiting") continue
      if (controller.signal.aborted || run !== runRef.current) break
      update(job.id, { status: "reading" })
      try {
        const result = await extractDocument(
          hotel,
          job.file,
          template,
          (done, total) => update(job.id, { done, total }),
          controller.signal,
        )
        update(job.id, { status: "done", result })
      } catch (e) {
        if (controller.signal.aborted) break
        update(job.id, { status: "failed", error: e instanceof Error ? e.message : String(e) })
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

  const hasUnreviewed = results.length > 0 && actionable.length > 0
  const requestClose = () => {
    // Only the Cancel button stops an upload, not a stray click or Escape.
    if (running) return
    if (hasUnreviewed) setConfirmDiscard(true)
    else reset()
  }

  const setDecision = (item: ReviewItem, patch: Partial<FieldDecision> | Partial<RowDecision>) =>
    setDecisions((prev) => ({
      ...prev,
      [item.id]: { ...(prev[item.id] ?? defaultDecision(item)), ...patch } as Decision,
    }))

  const selectAllNew = () =>
    setDecisions((prev) => {
      const next = { ...prev }
      for (const item of items) {
        if (isBulkSelectable(item)) {
          next[item.id] = { ...(prev[item.id] ?? defaultDecision(item)), selected: true } as Decision
        }
      }
      return next
    })

  const accept = () => {
    if (batchHotel !== hotelId) {
      reset()
      return
    }
    const full = Object.fromEntries(items.map((i) => [i.id, decisionOf(i)]))
    const { sections: next, applied } = applyDecisions(sections, items, full)
    if (applied > 0) {
      onApply(next)
      toast.success(
        `Added ${applied} ${applied === 1 ? "fact" : "facts"} to the editor. Check them, then click Save to make them live.`,
      )
    }
    reset()
  }

  const doneCount = jobs.filter((j) => j.status === "done").length

  return (
    <>
      {showCard && (
        <Card
          className={cn("mb-5 transition-colors", dragging && "border-primary bg-primary/5")}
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
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                <FileText className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-foreground">Add from document</div>
                <div className="text-xs text-muted-foreground">
                  Upload PDF or Word files, like a guest handbook or fact sheet. You review every fact before it is added.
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
      <Dialog open={phase === "reading"} onOpenChange={(open) => !open && requestClose()}>
        <DialogContent className="sm:max-w-xl" showCloseButton={!running}>
          <DialogHeader>
            <DialogTitle>Reading your documents</DialogTitle>
            <DialogDescription>
              {running
                ? "This can take a minute or two for long files. Keep this window open."
                : doneCount > 0
                  ? "Done. Review what was found before anything is added."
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
                  Close
                </Button>
                {doneCount > 0 && <Button onClick={() => setPhase("review")}>Review results</Button>}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Review */}
      <Dialog open={phase === "review"} onOpenChange={(open) => !open && requestClose()}>
        <DialogContent className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-5xl">
          <DialogHeader className="border-b border-border p-4 sm:p-6">
            <DialogTitle className="px-6 sm:px-0">Review facts from your documents</DialogTitle>
            <DialogDescription>
              Choose what to add. Nothing is added unless you select it, and nothing reaches callers until you click Save.
            </DialogDescription>
          </DialogHeader>
          <ReviewBody
            jobs={jobs}
            items={items}
            sections={sections}
            decisionOf={decisionOf}
            setDecision={setDecision}
          />
          <DialogFooter className="flex-row flex-wrap items-center gap-2 border-t border-border p-4 sm:justify-between">
            <Button variant="outline" size="sm" onClick={selectAllNew} disabled={!items.some(isBulkSelectable)}>
              Select all new
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <span className="whitespace-nowrap text-xs text-muted-foreground">{selectedCount} selected</span>
              <Button variant="outline" onClick={requestClose}>
                Cancel
              </Button>
              <Button onClick={accept} disabled={selectedCount === 0}>
                Add to knowledge base
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close without adding?</AlertDialogTitle>
            <AlertDialogDescription>
              The facts found in your documents will be discarded. You can upload the files again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmDiscard(false)
                reset()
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
        <span className="flex-1 min-w-0 truncate font-medium" title={job.file.name}>
          {job.file.name}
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

function ReviewBody({
  jobs,
  items,
  sections,
  decisionOf,
  setDecision,
}: {
  jobs: Job[]
  items: ReviewItem[]
  sections: ResearchSection[]
  decisionOf: (item: ReviewItem) => Decision
  setDecision: (item: ReviewItem, patch: Partial<FieldDecision> | Partial<RowDecision>) => void
}) {
  const problems = jobs.filter((j) => j.status === "failed" || (j.result?.warnings.length ?? 0) > 0)
  const guest = items.filter((i) => !i.internal)
  const internal = items.filter((i) => i.internal && i.status !== "same")
  const bySection = sections
    .map((s) => ({ section: s, items: guest.filter((i) => i.sectionId === s.id) }))
    .filter((g) => g.items.length > 0)
  const titleOf = (id: string) => sections.find((s) => s.id === id)?.title ?? id

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
      {problems.length > 0 && (
        <div className="space-y-2">
          {problems.map((j) => (
            <div key={j.id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <div className="font-semibold">{j.file.name}</div>
              {j.error && <div>{j.error}</div>}
              {j.result?.warnings.map((w) => <div key={w}>{w}</div>)}
            </div>
          ))}
        </div>
      )}

      {items.length === 0 && (
        <div className="py-10 text-center text-sm text-muted-foreground">
          No facts for guests were found in these files.
        </div>
      )}

      {bySection.map(({ section, items: secItems }) => {
        const open = secItems.filter((i) => i.status !== "same")
        const same = secItems.filter((i) => i.status === "same")
        return (
          <section key={section.id} className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">{section.title}</h3>
            {open.map((item) => (
              <ItemCard key={item.id} item={item} decision={decisionOf(item)} setDecision={setDecision} />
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
              These look like staff-only details. The phone agent can say anything in the knowledge base to callers, so only add one if guests may hear it.
            </p>
          </div>
          {internal.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              sectionTitle={titleOf(item.sectionId)}
              decision={decisionOf(item)}
              setDecision={setDecision}
            />
          ))}
        </section>
      )}
    </div>
  )
}

function SameList({ items }: { items: ReviewItem[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="text-xs text-muted-foreground">
      <button className="flex items-center gap-1 hover:text-foreground" onClick={() => setOpen((o) => !o)}>
        <ChevronRight className={cn("w-3.5 h-3.5 transition-transform", open && "rotate-90")} />
        {items.length} already in the knowledge base
      </button>
      {open && (
        <ul className="mt-1.5 ml-5 space-y-1">
          {items.map((i) => (
            <li key={i.id}>
              <span className="font-medium">{i.kind === "field" ? i.label : i.name}</span>
              {i.kind === "field" && `: ${i.current}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function SourceLine({ c }: { c: Candidate }) {
  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <span className="font-medium text-foreground/80">{c.fileName}</span>
      {c.location && <span>, {c.location}</span>}
      {c.quote && <span className="block italic break-words">“{c.quote}”</span>}
      {c.quoteVerified === false && (
        <span className="mt-0.5 flex items-center gap-1 text-amber-700 not-italic">
          <AlertTriangle className="w-3 h-3" />
          Couldn&apos;t find this quote in the document. Check it before adding.
        </span>
      )}
      {c.quoteVerified === null && (
        <span className="mt-0.5 block">Read from a scan or image, so we couldn&apos;t double-check the quote.</span>
      )}
    </div>
  )
}

function ItemCard({
  item,
  sectionTitle,
  decision,
  setDecision,
}: {
  item: ReviewItem
  sectionTitle?: string
  decision: Decision
  setDecision: (item: ReviewItem, patch: Partial<FieldDecision> | Partial<RowDecision>) => void
}) {
  const selected = willChange(item, decision)
  return (
    <div className={cn("rounded-lg border p-3 sm:p-4 bg-background", selected ? "border-primary" : "border-border")}>
      {item.kind === "field" ? (
        <FieldReview item={item} sectionTitle={sectionTitle} d={decision as FieldDecision} set={(p) => setDecision(item, p)} />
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
  if (item.status === "conflict") {
    return <Badge variant="outline" className="text-[10px] border-orange-300 text-orange-700">Different from current</Badge>
  }
  const isNewField = item.kind === "field" && !item.fieldKey
  const isNewRow = item.kind === "row" && !item.existingId
  return (
    <Badge variant="secondary" className="text-[10px]">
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
    <RadioGroup value={value} onValueChange={(v) => onChange(v as Choice)} className="flex flex-wrap gap-x-4 gap-y-1.5">
      {(
        [
          ["keep", "Keep current"],
          ["replace", "Replace"],
          ...(allowAppend ? [["append", "Add to current"]] : []),
        ] as [Choice, string][]
      ).map(([v, label]) => (
        <label key={v} className="flex items-center gap-1.5 text-xs cursor-pointer">
          <RadioGroupItem value={v} />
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
  if (candidates.length === 1) return <SourceLine c={candidates[0]} />
  return (
    <div className="mt-2">
      <p className="text-xs text-muted-foreground mb-1.5">Your files say different things. Pick one:</p>
      <RadioGroup value={String(pick)} onValueChange={(v) => onPick(Number(v))} className="gap-2">
        {candidates.map((c, i) => (
          <label key={i} className="flex items-start gap-2 rounded-md border border-border p-2 cursor-pointer">
            <RadioGroupItem value={String(i)} className="mt-0.5" />
            <div className="min-w-0">
              <div className="text-sm break-words">{displayValue(c.value)}</div>
              <SourceLine c={c} />
            </div>
          </label>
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
  sectionTitle,
  d,
  set,
}: {
  item: FieldItem
  sectionTitle?: string
  d: FieldDecision
  set: (p: Partial<FieldDecision>) => void
}) {
  const conflict = item.status === "conflict"
  const editor = (
    <Textarea
      value={d.value}
      rows={Math.min(4, Math.max(1, Math.ceil(d.value.length / 70)))}
      className="min-h-0 text-sm"
      onChange={(e) =>
        set(conflict ? { value: e.target.value } : { value: e.target.value, selected: true })
      }
    />
  )
  return (
    <div>
      <div className="flex items-start gap-2.5">
        {!conflict && (
          <Checkbox
            className="mt-0.5"
            checked={d.selected}
            onCheckedChange={(v) => set({ selected: v === true })}
            aria-label={`Add ${item.label}`}
          />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{item.label}</span>
            {sectionTitle && <span className="text-xs text-muted-foreground">in {sectionTitle}</span>}
            <StatusBadge item={item} />
          </div>
          <Alternatives
            candidates={item.candidates}
            pick={d.pick}
            onPick={(i) => set({ pick: i, value: String(item.candidates[i].value) })}
          />
          {conflict ? (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">Current</div>
                <div className="rounded-md bg-muted/60 px-3 py-2 text-sm break-words">{item.current}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">From document</div>
                {editor}
              </div>
              <div className="sm:col-span-2">
                <ChoiceGroup
                  value={d.mode}
                  onChange={(mode) => set({ mode, selected: mode !== "keep" })}
                />
              </div>
            </div>
          ) : (
            <div className="mt-2">{editor}</div>
          )}
        </div>
      </div>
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
                        Current: <span className="text-foreground">{displayValue(cell.current)}</span>
                      </div>
                    )}
                    {cell.candidates.length > 1 && (
                      <Alternatives
                        candidates={cell.candidates}
                        pick={cd.pick}
                        onPick={(i) => setCell(cell.column, { pick: i, value: cell.candidates[i].value })}
                      />
                    )}
                    <CellEditor cell={cell} value={cd.value} onChange={(value) => setCell(cell.column, { value })} />
                    {cell.status === "conflict" && (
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
  return <Input value={String(value)} onChange={(e) => onChange(e.target.value)} className="h-8 text-sm" />
}

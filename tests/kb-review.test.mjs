import assert from 'node:assert/strict'
import test from 'node:test'
import { applyDecisions, buildReviewItems, defaultDecision } from '../lib/kb-documents.ts'
import {
  displayValue, isMissing, manualField, manualRow, needsReview, resolve, sources, weaklySourced,
} from '../lib/kb-sources.ts'
import { collectAttention } from '../lib/knowledge-search.ts'
import { preserveEdits } from '../lib/research-merge.ts'
import { sectionsToEntries } from '../lib/knowledge-serialize.ts'

const web = { url: 'https://hotel.example/rooms', title: 'Rooms', at: '2026-12-19T10:00:00Z' }
const rooms = {
  key: 'rooms', label: 'Total Rooms', value: '757', source: 'website', web, edited: false,
  confidence: 'review', review_reason: 'The website lists 757 rooms, but a renovation notice lists 718.',
}
const lang = { key: 'lang', label: 'Languages', value: 'English', source: 'ota', confidence: 'likely', edited: false }
const blank = { key: 'email', label: 'Email', value: '   ', confidence: 'confirmed', critical: true, edited: false }
const no = { key: 'shuttle', label: 'Shuttle', value: 'No', confidence: 'missing', edited: false }
const bar = { id: 'bar', name: 'Sand Bar', hours: 'Summer', conf: 'review', src: 'website', review_reason: 'Hours vary by source.' }
const sections = (fields = [rooms, lang, blank, no], items = [bar]) => [
  { id: 'overview', title: 'Overview', fields },
  { id: 'dining', title: 'Dining', type: 'catalog', schema: [{ key: 'name', label: 'Name' }, { key: 'hours', label: 'Hours' }],
    meta: [{ key: 'ordering', label: 'Ordering', value: '', confidence: 'missing' }], items },
]

test('missing is decided by the trimmed value, not the stored level', () => {
  assert.equal(isMissing(blank), true)
  assert.equal(isMissing(no), false)
  assert.equal(isMissing({ value: 'Not applicable' }), false)
  assert.deepEqual(collectAttention(sections(), 'missing').map(h => h.label), ['Email', 'Ordering'])
})

test('only review and likely values are flagged, across fields and catalog rows', () => {
  assert.equal(needsReview(rooms), true)
  assert.equal(weaklySourced(lang), true)
  assert.equal(needsReview({ ...rooms, confidence: 'confirmed' }), false)
  assert.equal(needsReview({ ...rooms, value: '' }), false)
  assert.equal(needsReview(bar), true)
  const review = collectAttention(sections(), 'review')
  assert.deepEqual(review.map(h => [h.label, h.reason]), [
    ['Total Rooms', rooms.review_reason], ['Sand Bar', bar.review_reason],
  ])
  assert.deepEqual(collectAttention(sections(), 'weak').map(h => h.label), ['Languages'])
})

test('resolve clears the flag, keeps the classification, sources and history, and never reaches the agent', () => {
  const done = resolve(rooms)
  assert.equal(needsReview(done), false)
  assert.equal(done.confidence, 'review')
  assert.deepEqual(done.resolved, { level: 'review', value: '757', reason: rooms.review_reason, pending: true })
  assert.deepEqual(sources(done), sources(rooms))
  assert.equal(weaklySourced(resolve(lang)), false)
  const row = resolve(bar)
  assert.equal(needsReview(row), false)
  assert.equal(displayValue(row), displayValue(bar))
  const [before] = sectionsToEntries(sections())
  const [after] = sectionsToEntries(sections([done, lang, blank, no], [row]))
  assert.equal(after.content, before.content)
  assert.ok(!after.content.includes('renovation'))
})

test('editing a field or row settles the review', () => {
  const edited = manualField(rooms, '718')
  assert.equal(needsReview(edited), false)
  assert.equal(edited.review_reason, undefined)
  assert.equal(edited.history[0].value, '757')
  const row = manualRow(bar, { hours: 'Year-round' })
  assert.equal(row.conf, 'confirmed')
  assert.equal(needsReview(row), false)
  assert.equal(needsReview(manualRow(resolve(bar), { hours: 'x' })), false)
})

test('accepting a document value settles the review', () => {
  const proposals = [{
    section_id: 'overview', field: { key: 'rooms', label: 'Total Rooms', value: '718', in_meta: false },
    page: 2, quote: '718 rooms', quote_verified: true, audience: 'guest',
  }]
  const before = [{ id: 'overview', title: 'Overview', fields: [rooms] }]
  const items = buildReviewItems([{ fileName: 'Fact sheet.pdf', result: { proposals } }], before)
  const [item] = items
  const choice = { ...defaultDecision(item), selected: true, mode: 'replace', value: '718' }
  const [field] = applyDecisions(before, items, { [item.id]: choice }).sections[0].fields
  assert.equal(field.value, '718')
  assert.equal(needsReview(field), false)
})

test('a rescan keeps a resolution unless the value changes or a new conflict appears', () => {
  const saved = { ...resolve(rooms), resolved: { level: 'review', value: '757', at: '2026-12-19T11:00:00Z', platform: true } }
  const savedLang = { ...lang, resolved: { level: 'likely', value: 'English', at: '2026-12-19T11:00:00Z' } }
  const scan = (r, l) => preserveEdits(
    [{ id: 'overview', title: 'Overview', fields: [r, l] }],
    [{ id: 'overview', title: 'Overview', fields: [saved, savedLang] }],
  )[0].fields
  // Same value, same conflict reported again: stays resolved.
  let [r, l] = scan({ ...rooms, review_reason: 'Worded differently this time.' }, lang)
  assert.equal(needsReview(r), false)
  assert.equal(r.resolved.at, '2026-12-19T11:00:00Z')
  assert.equal(weaklySourced(l), false)
  // A value that was only weakly sourced now conflicts: the warning reopens.
  ;[r, l] = scan(rooms, { ...lang, confidence: 'review', review_reason: 'Website now lists Spanish too.' })
  assert.equal(needsReview(l), true)
  // A different value needs a fresh look.
  ;[r] = scan({ ...rooms, value: '718' }, lang)
  assert.equal(needsReview(r), true)
  assert.equal(r.resolved, undefined)
  assert.equal(r.history[0].value, '757')
})

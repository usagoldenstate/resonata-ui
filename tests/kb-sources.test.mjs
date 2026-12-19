import assert from 'node:assert/strict'
import test from 'node:test'
import { applyDecisions, buildReviewItems, defaultDecision } from '../lib/kb-documents.ts'
import { manualField, manualRow, sources, safeLink, sourceLabel } from '../lib/kb-sources.ts'
import { preserveEdits } from '../lib/research-merge.ts'
import { entriesToSections, sectionsToEntries } from '../lib/knowledge-serialize.ts'

const web = { url: 'https://hotel.example/policies/pets?q=dogs#fees', title: 'Pets', at: '2026-12-19T10:00:00Z' }
const field = { key: 'pets', label: 'Pets', value: 'Dogs allowed.', source: 'website', web, edited: false }
const section = (f = field) => [{ id: 'rules', title: 'Rules', fields: [f] }]

function accept(before, value, mode, edit = value) {
  const proposals = [{
    section_id: 'rules', field: { key: 'pets', label: 'Pets', value, in_meta: false },
    page: 14, quote: value, quote_verified: true, audience: 'guest',
  }]
  const items = buildReviewItems([{ fileName: 'Hotel.pdf', result: { proposals } }], before)
  const [item] = items
  const choice = { ...defaultDecision(item), selected: true, mode, value: edit }
  return applyDecisions(before, items, { [item.id]: choice }).sections
}

test('append retains exact contributions, replacement archives both, voice text excludes history', () => {
  const mixed = accept(section(), '$50 fee.', 'append')
  const current = mixed[0].fields[0]
  assert.deepEqual(sources(current).map(c => [c.kind, c.text, c.ref ?? c.url]), [
    ['document', '$50 fee.', 'Hotel.pdf, p. 14'], ['web', field.value, web.url],
  ])
  assert.deepEqual(preserveEdits(section(), mixed)[0].fields[0], current)
  const replaced = accept(mixed, 'No pets.', 'replace')
  const entries = sectionsToEntries(replaced)
  assert.equal(entries[0].content, 'Rules\nPets: No pets.')
  const [restored] = entriesToSections(JSON.parse(JSON.stringify(entries)), [])
  assert.equal(sources(restored.fields[0]).length, 1)
  assert.deepEqual(restored.fields[0].history[0].citations.map(c => c.kind), ['document', 'web'])
})

test('editing a suggestion keeps the reference but attributes the new wording to a human', () => {
  const [out] = accept(section(), 'No pets.', 'replace', 'Service animals only.')
  const [c] = sources(out.fields[0])
  assert.equal(c.kind, 'manual')
  assert.equal(c.ref, 'Hotel.pdf, p. 14')
  assert.equal(c.pending, true)
  assert.equal(out.fields[0].history[0].citations[0].url, web.url)
})

test('three previous values, unlimited current sources and no history churn for unchanged values', () => {
  let draft = section()
  for (let i = 1; i <= 7; i++) draft = accept(draft, 'Rule ' + i, 'append')
  const f = draft[0].fields[0]
  assert.equal(f.history.length, 3)
  // Newest first: the oldest kept value is the one from before 'Rule 5'.
  assert.deepEqual(f.history.map(h => ['Rule 4', 'Rule 5', 'Rule 6', 'Rule 7'].filter(r => h.value.includes(r)).at(-1)), ['Rule 6', 'Rule 5', 'Rule 4'])
  assert.equal(sources(f).length, 8)
  assert.equal(manualField(f, f.value), f)
  const cleared = manualField(f, '')
  assert.equal(cleared.history[0].citations.length, 8)
  assert.equal(sectionsToEntries(section(cleared))[0].content, '')
  const refreshed = preserveEdits(section({ ...field, value: 'No dogs.' }), section())
  const again = preserveEdits(section({ ...field, value: 'No dogs.' }), refreshed)
  assert.equal(again[0].fields[0].history.length, 1)
  assert.equal(again[0].fields[0].history[0].value, field.value)
})

test('row edits retain unaffected web columns, coalesce typing and survive scans', () => {
  for (const group of ['items', 'pools', 'venues']) {
    const original = { id: 'p', name: 'Terrace', hours: '9-5', web, src: 'website' }
    const changed = manualRow(manualRow(original, { hours: '8' }), { hours: '8-4' })
    assert.equal(changed.history.length, 1)
    assert.deepEqual(sources(changed).map(c => [c.column, c.kind]), [['hours', 'manual'], ['name', 'web']])
    const fresh = [{ id: 's', [group]: [original] }]
    const merged = preserveEdits(fresh, [{ id: 's', [group]: [changed] }])
    assert.deepEqual(merged[0][group], [changed])
  }
})

test('legacy metadata is shown without assigning fictional timestamps or links', () => {
  assert.equal(sources({ ...field, web: undefined })[0].url, undefined)
  assert.equal(sources({ ...field, source: 'manual', web: undefined })[0].at, undefined)
  assert.equal(sources({ src: 'document', srcRef: 'Rules.docx', name: 'Deck', id: 'v' })[0].ref, 'Rules.docx')
})

test('platform edit labels use saved attribution even for a different viewer', () => {
  assert.equal(sourceLabel({ kind: 'manual', platform: true }, false), 'Resonata edited')
  assert.equal(sourceLabel({ kind: 'manual', pending: true }, true), 'Resonata edited')
  assert.equal(sourceLabel({ kind: 'manual', platform: false }, true), 'Manual edit')
  assert.equal(sourceLabel({ kind: 'document', pending: true }, true), 'Document')
})

test('only safe public link schemes are clickable, including after an import', () => {
  assert.equal(safeLink(web.url), web.url)
  for (const bad of ['javascript:bad()', 'data:text/html,hi', '/local', 'https://hotel.com@other.com']) {
    assert.equal(safeLink(bad), undefined)
  }
})

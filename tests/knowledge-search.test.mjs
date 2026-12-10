import test from 'node:test'
import assert from 'node:assert/strict'
import { collectHits, makeSnippet } from '../lib/knowledge-search.ts'

const dining = (reservations) => [{
  id: 'dining',
  title: 'Dining',
  type: 'catalog',
  schema: [
    { key: 'name', label: 'Name', flex: '1' },
    { key: 'reservations', label: 'Reservations Recommended', flex: '1', type: 'boolean' },
  ],
  items: [{ id: 'd1', name: 'Surf Point 360', reservations, conf: 'confirmed', src: 'website' }],
}]

// The page runs both steps for every result, and each one used to crash.
const search = (sections, query) =>
  collectHits(sections, query).map((h) => [h.label, makeSnippet(h.value, query)])

const reservationsLabel = 'Surf Point 360 · Reservations Recommended'

test('a true/false catalog value is searched and shown as Yes or No', () => {
  for (const [stored, shown] of [[true, 'Yes'], [false, 'No']]) {
    assert.deepEqual(search(dining(stored), 'reservations'), [[reservationsLabel, shown]])
    assert.deepEqual(search(dining(stored), shown), [[reservationsLabel, shown]])
    assert.deepEqual(search(dining(stored), 'surf'), [['Surf Point 360 · Name', 'Surf Point 360']])
    assert.deepEqual(search(dining(stored), 'zzz'), [])
  }
})

test('blank catalog values are skipped and text values are unchanged', () => {
  for (const blank of ['', null, undefined]) {
    assert.deepEqual(search(dining(blank), 'reservations'), [])
  }
  assert.deepEqual(search(dining('Weekends only'), 'weekends'), [[reservationsLabel, 'Weekends only']])
})

test('plain fields match on their label even when empty', () => {
  const sections = [{ id: 'pets', title: 'Pets', fields: [{ key: 'fee', label: 'Pet fee', value: '' }] }]
  assert.deepEqual(search(sections, 'PET FEE'), [['Pet fee', '']])
})

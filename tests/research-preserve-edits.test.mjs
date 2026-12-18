import test from 'node:test'
import assert from 'node:assert/strict'
import { preserveEdits } from '../lib/research-merge.ts'

const field = (key, value, extra = {}) => ({
  key, label: key, value, confidence: 'likely', source: 'website', critical: false, edited: false, ...extra,
})

test('edited fields override fresh values and keep their source note', () => {
  const existing = [{ id: 'checkin', title: 'Check-in', fields: [
    field('cin', '4 PM', { edited: true, source: 'document', sourceRef: 'Handbook.pdf, p. 4' }),
    field('cout', '11 AM'),
  ] }]
  const fresh = [{ id: 'checkin', title: 'Check-in', fields: [field('cin', '3 PM'), field('cout', 'Noon')] }]
  const [sec] = preserveEdits(fresh, existing)
  assert.deepEqual(sec.fields[0], {
    ...field('cin', '4 PM'), confidence: 'confirmed', edited: true, source: 'document', sourceRef: 'Handbook.pdf, p. 4',
  })
  assert.equal(sec.fields[1].value, 'Noon') // unedited: the fresh value wins
})

test('edited fields the fresh result dropped are added back', () => {
  const existing = [
    { id: 'checkin', title: 'Check-in', fields: [field('checkin_doc_1', '$40', { edited: true, custom: true, source: 'document', sourceRef: 'A.pdf' })] },
    { id: 'spa', title: 'Spa', fields: [field('spaName', 'Willow', { edited: true }), field('spaHours', '9-5')] },
  ]
  const fresh = [{ id: 'checkin', title: 'Check-in', fields: [field('cin', '3 PM')] }]
  const out = preserveEdits(fresh, existing)
  assert.deepEqual(out.map((s) => s.id), ['checkin', 'spa'])
  assert.deepEqual(out[0].fields.map((f) => [f.key, f.value, f.sourceRef]), [['cin', '3 PM', undefined], ['checkin_doc_1', '$40', 'A.pdf']])
  // Only the operator's work survives from a section the scan dropped.
  assert.deepEqual(out[1].fields.map((f) => f.key), ['spaName'])
})

test('custom sections survive a scan that does not return them', () => {
  const custom = { id: 'c_1', title: 'Shuttle', custom: true, fields: [field('c_1_1', 'Every 30 min')] }
  const out = preserveEdits([{ id: 'checkin', title: 'Check-in', fields: [] }], [custom])
  assert.deepEqual(out[1], custom)
})

test('document rows replace same-named fresh rows or are appended; others are replaced', () => {
  const schema = [{ key: 'name', label: 'Name' }, { key: 'hours', label: 'Hours' }]
  const existing = [
    { id: 'dining', title: 'Dining', type: 'catalog', schema, items: [
      { id: 'd1', name: 'Rose Tavern', hours: '5-10 PM', conf: 'confirmed', src: 'document', srcRef: 'A.pdf, p. 2' },
      { id: 'd2', name: 'Old Bar', hours: '', conf: 'likely', src: 'website' },
      { id: 'd3', name: 'Dockside Cafe', hours: '7-2', conf: 'confirmed', src: 'document' },
    ] },
    { id: 'pool', title: 'Pool', type: 'pool', fields: [], pools: [{ id: 'p1', name: 'Lake Pool', src: 'document' }] },
  ]
  const fresh = [
    { id: 'dining', title: 'Dining', type: 'catalog', schema, items: [
      { id: 'n1', name: 'ROSE TAVERN', hours: '5-9 PM', conf: 'likely', src: 'website' },
      { id: 'n2', name: 'New Bistro', hours: '', conf: 'likely', src: 'website' },
    ] },
    { id: 'pool', title: 'Pool', type: 'pool', fields: [], pools: [{ id: 'q1', name: 'Rooftop', src: 'website' }] },
  ]
  const [dining, pool] = preserveEdits(fresh, existing)
  assert.deepEqual(dining.items.map((i) => i.id), ['d1', 'n2', 'd3'])
  assert.deepEqual(pool.pools.map((p) => p.id), ['q1', 'p1'])
})

test('with no operator work the fresh result is used as is', () => {
  const fresh = [{ id: 'checkin', title: 'Check-in', fields: [field('cin', '3 PM')] }]
  const out = preserveEdits(fresh, [{ id: 'checkin', title: 'Check-in', fields: [field('cin', '2 PM')] }, { id: 'spa', title: 'Spa', fields: [field('x', 'y')] }])
  assert.deepEqual(out.map((s) => s.id), ['checkin'])
  assert.equal(out[0].fields[0].value, '3 PM')
})

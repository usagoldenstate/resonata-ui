import test from 'node:test'
import assert from 'node:assert/strict'
import { agentCanOffer, bulkEdit, canBePreferred, isSelectable, matchesFilter } from '../lib/rate-mapping.ts'

const plan = (over = {}) => ({
  code: 'RACK', title: 'Flexible', description: '', flags: [], rooms: [{ id: '1', rate: 'R', name: 'King' }],
  approved: [], visibility: 'unreviewed', unsupported: false, missing: false, base: false, sample: null,
  name: '', included: '', cancellation: '', deposit: '', ...over,
})

test('only rates marked Offer count as offered or can become preferred', () => {
  const p = plan()
  assert.equal(agentCanOffer(p, false), true)
  assert.equal(matchesFilter(p, 'offered'), false)
  assert.equal(canBePreferred(p, false, null), false)
  assert.equal(canBePreferred(p, false, 'RACK'), true) // already saved, still usable
  assert.equal(canBePreferred(p, true, 'RACK'), false) // hidden once unreviewed rates are hidden
  assert.equal(canBePreferred(plan({ visibility: 'offer' }), true, null), true)
  assert.equal(canBePreferred(plan({ visibility: 'hide' }), false, 'RACK'), false)
})

test('every plan lands in exactly one filter', () => {
  for (const p of [plan(), plan({ visibility: 'offer' }), plan({ visibility: 'hide' }), plan({ unsupported: true })])
    assert.equal(['offered', 'unreviewed', 'not_offered'].filter((f) => matchesFilter(p, f)).length, 1)
})

test('bulk changes apply, keep blank fields and leave unchanged plans alone', () => {
  const p = plan({ deposit: 'Own deposit' })
  const next = bulkEdit(p, { visibility: 'hide', cancellation: ' 24 hours ', deposit: ' ' }, false)
  assert.deepEqual([next.visibility, next.cancellation, next.deposit], ['hide', '24 hours', 'Own deposit'])
  assert.equal(p.visibility, 'unreviewed')
  assert.equal(bulkEdit(next, { visibility: 'hide' }, false), next)
})

test('restricted, base and missing plans are protected', () => {
  assert.equal(isSelectable(plan({ unsupported: true })), false)
  assert.equal(isSelectable(plan({ base: true })), false)
  const missing = plan({ unsupported: true, missing: true, visibility: 'offer' })
  assert.equal(bulkEdit(missing, { visibility: 'offer' }, false), null)
  assert.equal(bulkEdit(missing, { visibility: 'hide' }, false).visibility, 'hide')
})

test('a Cloudbeds package is only offered once it is complete', () => {
  const ready = { name: 'B&B', included: 'Breakfast', cancellation: 'None', approved: [['1', 'R']] }
  assert.equal(bulkEdit(plan(), { visibility: 'offer' }, true), null)
  assert.equal(bulkEdit(plan(ready), { visibility: 'offer' }, true), null)
  assert.equal(bulkEdit(plan(ready), { visibility: 'offer', deposit: 'Pay now' }, true).visibility, 'offer')
  // Approvals for rooms the PMS dropped do not count.
  assert.equal(bulkEdit(plan({ ...ready, deposit: 'x', approved: [['9', 'R']] }), { visibility: 'offer' }, true), null)
})

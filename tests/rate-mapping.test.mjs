import test from 'node:test'
import assert from 'node:assert/strict'
import { agentCanOffer, bulkEdit, canBePreferred, hasRateMapping, isSelectable, matchesFilter, pmsLines, policyText, restrictionText, settingsPolicyRooms } from '../lib/rate-mapping.ts'

const plan = (over = {}) => ({
  code: 'RACK', title: 'Flexible', description: '', flags: [], rooms: [{ id: '1', rate: 'R', name: 'King' }],
  approved: [], visibility: 'unreviewed', unsupported: false, missing: false, base: false, sample: null,
  name: '', included: '', cancellation: '', deposit: '', ...over,
})

test('rate mapping covers OPERA, Cloudbeds and StayNTouch only', () => {
  for (const p of ['opera', 'cloudbeds', 'stayntouch']) assert.equal(hasRateMapping(p), true)
  for (const p of ['mock', 'toString', '', null, undefined]) assert.equal(hasRateMapping(p), false)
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

test('restrictions read as words and repeat only once', () => {
  assert.equal(restrictionText({ flags: ['supressRate', 'suppressRate', 'dayUse'] }), 'Rate details suppressed, Day use')
  assert.equal(restrictionText({ flags: ['Promo code required'] }), 'Promo code required')
})

test('the Settings policy covers a package, so its text is not asked for again', () => {
  const policies = { cancellation: 'Free cancellation until…', rates: ['R'], deposit: 'Charged at booking.' }
  const pkg = plan({
    name: 'Breakfast', included: 'Breakfast', cancellation: '', deposit: '', approved: [['1', 'R']],
    rooms: [{ id: '1', rate: 'R', name: 'King' }, { id: '2', rate: 'S', name: 'Suite' }],
  })
  assert.equal(bulkEdit(pkg, { visibility: 'offer' }, true), null)
  assert.equal(bulkEdit(pkg, { visibility: 'offer' }, true, policies).visibility, 'offer')
  // Approving a room on an uncovered rate brings the requirement back.
  const both = { ...pkg, approved: [['1', 'R'], ['2', 'S']] }
  assert.equal(bulkEdit(both, { visibility: 'offer' }, true, policies), null)
  assert.deepEqual(settingsPolicyRooms(both, policies).covered.map((r) => r.name), ['King'])
  // The old hand-written text is not tied to rates, so it covers none.
  assert.equal(settingsPolicyRooms(pkg, { ...policies, rates: null }).covered.length, 0)
})

test('OPERA details read as plain lines, and unread is not the same as none', () => {
  const policy = (over = {}) => ({
    text: 'Free until 6 PM the day before', code: 'CXL24H', start: '2026-05-24', end: '2026-12-31',
    guarantees: [], conditions: [], all_rates: false, ...over,
  })
  const d = {
    packages: [{ name: 'Continental Breakfast', code: 'BRKFST', rhythm: 'EveryNight', per: 'PerAdult' },
      { name: '', code: 'SPA', rhythm: 'CertainNightsOfTheWeek', per: null }],
    cancellation: [policy(), policy({ text: '', code: 'CXL48', start: '2027-01-01', end: null, all_rates: true })],
    deposit: [],
  }
  const today = '2026-12-15'
  assert.deepEqual(pmsLines(d, 'included', today), [
    'Continental Breakfast (every night, per adult)', 'SPA (certain nights of the week)'])
  assert.deepEqual(pmsLines(d, 'cancellation', today), [
    'Free until 6 PM the day before (until Dec 31, 2026)',
    'CXL48 (Jan 1, 2027 onward; applies to every rate)'])
  assert.deepEqual(pmsLines(d, 'deposit', today), [])
  assert.equal(pmsLines({ ...d, deposit: null, packages: null }, 'deposit', today), null)
  assert.equal(pmsLines({ ...d, packages: null }, 'included', today), null)
  assert.equal(policyText(policy({ guarantees: ['CC'], conditions: ['season SUMMER'] }), today),
    'Free until 6 PM the day before (until Dec 31, 2026; only with guarantee CC; only for season SUMMER)')
})

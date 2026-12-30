import test from 'node:test'
import assert from 'node:assert/strict'
import { changeStatusLabel, newStayHeading, stayLines } from '../lib/reservation-changes.ts'

const stay = (over = {}) => ({
  check_in: '2030-03-01', check_out: '2030-03-04', adults: 2, children: 1,
  total_before_tax: '300.00', total_with_taxes: '345.50', ...over,
})
const change = (over = {}) => ({ status: 'changed', needs_verification: false, new: stay(), old: stay(), ...over })

test('only a confirmed change is called the new stay', () => {
  assert.equal(newStayHeading(change()), 'New stay')
  assert.equal(newStayHeading(change({ needs_verification: true })), 'Quoted stay')
  assert.equal(newStayHeading(change({ status: 'quoted' })), 'Quoted stay')
  const unpriced = stay({ total_before_tax: null, total_with_taxes: null })
  assert.equal(newStayHeading(change({ status: 'unavailable', new: unpriced })), 'Requested stay')
})

test('status wording', () => {
  assert.equal(changeStatusLabel('changed'), 'Changed')
  assert.match(changeStatusLabel('changed', true), /check the reservation/)
  assert.equal(changeStatusLabel('a_later_status'), 'Change attempted')
  // Also the status when the caller agreed and the price then moved.
  assert.equal(changeStatusLabel('quoted'), 'Price given, but the change was not made')
})

test('a stay lists its dates, party and total, leaving out what is unknown', () => {
  const lines = stayLines(stay(), 'USD')
  assert.equal(lines.length, 3)
  assert.equal(lines[1], '2 adults, 1 child')
  assert.match(lines[2], /345\.50 with taxes/)
  assert.match(stayLines(stay({ total_with_taxes: null }), 'USD')[2], /300\.00 before tax/)
  assert.equal(stayLines(stay(), null)[2], '345.50 with taxes')
  assert.deepEqual(
    stayLines({ check_in: null, check_out: null, adults: null, children: null, total_before_tax: null, total_with_taxes: null }, null),
    [],
  )
})

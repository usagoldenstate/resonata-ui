import assert from 'node:assert/strict'
import test from 'node:test'
import { initialCallLogTimespan } from '../lib/date-range.ts'

const opensOn = (query) => initialCallLogTimespan(new URLSearchParams(query))

test('the call log opens on the last 30 days', () => {
  assert.equal(opensOn(''), '30')
  assert.equal(opensOn('hotel_id=h1'), '30')
})

test('a link keeps its dates, and one without dates covers all time', () => {
  assert.equal(opensOn('outcome=answered&date_from=2026-12-04&date_to=2026-12-10'), 'custom')
  assert.equal(opensOn('date_from=2026-12-04'), 'custom')
  assert.equal(opensOn('hotel_id=h1&q=RM_abc'), 'all')
  assert.equal(opensOn('agent_mode=informational'), 'all')
  assert.equal(opensOn('outcome=not_booked&date_from=&date_to='), 'all')
})

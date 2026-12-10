import test from 'node:test'
import assert from 'node:assert/strict'
import { INFORMATIONAL_OUTCOMES, NO_DRILLDOWN, drilldownLabel, informationalCallsHref, parseDrilldown, sharePercent, topReasons } from '../lib/informational-calls.ts'

const read = (href) => new URL(href, 'http://x').searchParams

test('a dashboard link is read back as the same call-log filter', () => {
  const range = { start: '2026-12-04', end: '2026-12-10' }
  // An outcome is the dropdown's own value, so no chip stands in for it.
  for (const { value } of INFORMATIONAL_OUTCOMES) {
    const outcome = read(informationalCallsHref({ range, outcome: value }))
    assert.equal(outcome.get('agent_mode'), 'informational')
    assert.equal(outcome.get('date_from'), '2026-12-04')
    assert.equal(outcome.get('outcome'), value)
    assert.deepEqual(parseDrilldown(outcome), NO_DRILLDOWN)
  }

  const reasons = ['New booking', 'Events and groups']
  assert.deepEqual(parseDrilldown(read(informationalCallsHref({ reasons }))), { ...NO_DRILLDOWN, reasons })
  const kb = parseDrilldown(read(informationalCallsHref({ kbSuggestionId: 'abc', kbLedToTransfer: true })))
  assert.deepEqual(kb, { ...NO_DRILLDOWN, kbSuggestionId: 'abc', kbLedToTransfer: true })
  assert.match(drilldownLabel(kb), /Sent to staff/)
  // A department is the dropdown's own value too.
  const department = read(informationalCallsHref({ range, department: 'Food & Beverage' }))
  assert.equal(department.get('transfer_department'), 'Food & Beverage')
  assert.deepEqual(parseDrilldown(department), NO_DRILLDOWN)
})

test('one reason is the dropdown\'s job, and junk is ignored', () => {
  const one = read(informationalCallsHref({ reasons: ['Policies'], transferred: true }))
  assert.equal(one.get('transferred'), 'true')
  assert.deepEqual(parseDrilldown(one), NO_DRILLDOWN)
  assert.deepEqual(parseDrilldown(read('/call-log?kb_led_to_transfer=true')), NO_DRILLDOWN)
  assert.equal(drilldownLabel(NO_DRILLDOWN), null)
})

test('all time sends no dates', () => {
  assert.equal(informationalCallsHref({ range: { start: '', end: '' } }), '/call-log?agent_mode=informational')
})

test('percentages wait for 30 calls', () => {
  assert.equal(sharePercent(10, 29), null)
  assert.equal(sharePercent(27, 60), '45%')
})

test('the transferred view ranks by transferred calls', () => {
  const rows = [
    { reason: 'Pool', calls: 31, transferred_calls: 2 },
    { reason: 'Parking', calls: 7, transferred_calls: 0 },
    { reason: 'Reservation', calls: 7, transferred_calls: 6 },
  ]
  assert.deepEqual(topReasons(rows, false, 2).map(r => r.reason), ['Pool', 'Parking'])
  assert.deepEqual(topReasons(rows, true), [{ reason: 'Reservation', count: 6 }, { reason: 'Pool', count: 2 }])
})

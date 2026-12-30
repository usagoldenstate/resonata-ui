import test from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, describeApiError, isAbortError, statusMessage } from '../lib/api-error.ts'

const failed = (status, body) =>
  new ApiError(status, 'https://api.test/api/v1/admin/hotels/h1', statusMessage(status), body)

test('shows the reason the server gave', () => {
  assert.equal(describeApiError(failed(422, { detail: 'Enter a US number.' })), 'Enter a US number.')
  assert.equal(describeApiError(failed(422, { detail: 'Enter a US number.' }), 'Not saved.'), 'Enter a US number.')
  assert.equal(describeApiError(failed(429, { detail: { code: 'cap', message: 'Quota reached.' } })), 'Quota reached.')
})

test('shows every item of a list', () => {
  assert.equal(describeApiError(failed(422, { detail: ['Pick a rate.', 'Pick a room.'] })), 'Pick a rate.; Pick a room.')
  assert.equal(
    describeApiError(failed(422, { detail: [
      { type: 'missing', loc: ['body', 'agent_name'], msg: 'Field required' },
      { type: 'x', loc: ['body', 'departments', 0, 'phone'], msg: 'Not a phone number' },
      { msg: 'No location' },
    ] })),
    'agent_name: Field required; departments.0.phone: Not a phone number; No location',
  )
})

test('falls back to readable text without a path or an object dump', () => {
  for (const body of [undefined, null, {}, { detail: '' }, { detail: [] }, { detail: [{}] }, { detail: { error: 'x' } }, 'text']) {
    for (const status of [400, 401, 403, 404, 409, 413, 422, 429, 500, 503]) {
      const text = describeApiError(failed(status, body))
      assert.equal(text, statusMessage(status))
      assert.doesNotMatch(text, /\/api\/|\[object/)
    }
    assert.equal(describeApiError(failed(500, body), 'Not saved.'), 'Not saved.')
  }
  assert.equal(describeApiError(failed(500, { detail: 'Internal Server Error' })), statusMessage(500))
})

test('explains a failed connection', () => {
  assert.match(describeApiError(new TypeError('Failed to fetch')), /Couldn't reach the server/)
  assert.match(describeApiError(new TypeError('Load failed')), /Couldn't reach the server/)
  assert.equal(describeApiError(new TypeError('NetworkError when attempting to fetch resource.'), 'Not saved.'), 'Not saved.')
})

test('keeps messages raised in the browser', () => {
  assert.equal(describeApiError(new Error('Over the 5 MiB limit.'), 'Not saved.'), 'Over the 5 MiB limit.')
  assert.equal(describeApiError('odd', 'Not saved.'), 'Not saved.')
})

test('recognizes a cancelled request', () => {
  assert.equal(isAbortError(new DOMException('Aborted', 'AbortError')), true)
  assert.equal(isAbortError(new TypeError('Failed to fetch')), false)
})

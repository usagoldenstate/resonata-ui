import test from 'node:test'
import assert from 'node:assert/strict'
import { cancellationSentence } from '../lib/cloudbeds-policy.ts'

// The same cases as test_policy_sentence_follows_the_deadline in the Resonata repo.
test('the preview says what the agent says', () => {
  assert.equal(
    cancellationSentence(3, '16:00', ' After that,\n the full stay is charged. '),
    'Free cancellation until 3 days before arrival at 4 PM. After that, the full stay is charged.',
  )
  assert.equal(
    cancellationSentence(1, '09:30', ''),
    'Free cancellation until 1 day before arrival at 9:30 AM. After that, a cancellation fee may apply.',
  )
  assert.match(cancellationSentence(0, '16:00', ''), /^Free cancellation until 4 PM on the day of arrival\./)
  assert.match(cancellationSentence(2, '00:00', ''), /at 12 AM\./)
  assert.match(cancellationSentence(2, '12:00', ''), /at 12 PM\./)
})

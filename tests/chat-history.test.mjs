import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildHistory, HISTORY_MAX_MESSAGE_CHARS, HISTORY_MAX_TOTAL_CHARS, SHORTENED_MARKER,
} from '../lib/chat-history.ts'

const turn = (role, text, status = 'done') => ({ id: text.slice(0, 8), role, text, status, tools: [] })
const exchange = (n, answer = `answer ${n}`, status) => [turn('user', `question ${n}`), turn('assistant', answer, status)]
const total = history => history.reduce((sum, m) => sum + m.content.length, 0)

test('sends completed exchanges in order', () => {
  assert.deepEqual(buildHistory([...exchange(1), ...exchange(2)]), [
    { role: 'user', content: 'question 1' }, { role: 'assistant', content: 'answer 1' },
    { role: 'user', content: 'question 2' }, { role: 'assistant', content: 'answer 2' },
  ])
  assert.deepEqual(buildHistory([]), [])
})

test('leaves out questions whose answer failed, was stopped or came back empty', () => {
  const history = buildHistory([
    ...exchange(1, 'partial', 'error'), ...exchange(2), ...exchange(3, ''), ...exchange(4, 'partial', 'streaming'),
  ])
  assert.deepEqual(history.map(m => m.content), ['question 2', 'answer 2'])
})

test('keeps the newest 30 messages and starts with a question', () => {
  const history = buildHistory(Array.from({ length: 20 }, (_, i) => exchange(i + 1)).flat())
  assert.equal(history.length, 30)
  assert.deepEqual(history[0], { role: 'user', content: 'question 6' })
  assert.equal(history.at(-1).content, 'answer 20')
})

test('shortens a message over the limit with a visible marker', () => {
  const exact = 'x'.repeat(HISTORY_MAX_MESSAGE_CHARS)
  assert.equal(buildHistory(exchange(1, exact))[1].content, exact)
  const long = buildHistory(exchange(1, 'x'.repeat(10_000)))[1].content
  assert.equal(long.length, HISTORY_MAX_MESSAGE_CHARS)
  assert.ok(long.endsWith(SHORTENED_MARKER))
  const emoji = buildHistory(exchange(1, 'x' + '😀'.repeat(5_000)))[1].content
  assert.ok(emoji.isWellFormed() && emoji.length <= HISTORY_MAX_MESSAGE_CHARS)
})

test('keeps the most recent exchanges within the total limit', () => {
  const history = buildHistory(Array.from({ length: 12 }, (_, i) => exchange(i + 1, 'x'.repeat(7_900))).flat())
  assert.ok(total(history) <= HISTORY_MAX_TOTAL_CHARS)
  assert.equal(history.length, 14)
  assert.deepEqual(history.at(-2), { role: 'user', content: 'question 12' })
  assert.equal(history[0].role, 'user')
})

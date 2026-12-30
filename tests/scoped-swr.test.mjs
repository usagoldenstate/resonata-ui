import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { SWRConfig } from 'swr'
import { useScopedSWR } from '../hooks/use-scoped-swr.ts'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const mounted = []
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()) })

// Real SWR with requests the test settles by hand.
function harness() {
  const requests = new Map()
  let seen
  const fetcher = ([, id, filter]) => new Promise((resolve, reject) => {
    requests.set(`${id}/${filter}`, { resolve, reject })
  })
  function Probe({ scope, filter }) {
    const { data, error, isLoading, isPrevious } = useScopedSWR(
      scope, scope && filter ? ['record', scope, filter] : null, fetcher, { shouldRetryOnError: false },
    )
    seen = { data, error, isLoading, isPrevious }
    return null
  }
  const element = props => React.createElement(
    SWRConfig, { value: { provider: () => cache, dedupingInterval: 0 } }, React.createElement(Probe, props),
  )
  const cache = new Map()
  let tree
  return {
    show: async (scope, filter = 'x') => {
      await act(async () => { if (tree) tree.update(element({ scope, filter })); else { tree = create(element({ scope, filter })); mounted.push(tree) } })
      return seen
    },
    settle: async (id, how, value) => {
      await act(async () => requests.get(id)[how](value))
      return seen
    },
  }
}

test('another scope never shows the last one\'s data, loading or failed', async () => {
  const h = harness()
  await h.show('A')
  assert.equal((await h.settle('A/x', 'resolve', 'data A')).data, 'data A')
  assert.equal((await h.show(null)).data, undefined)
  let seen = await h.show('B')
  assert.equal(seen.data, undefined)
  assert.equal(seen.isLoading, true)
  seen = await h.settle('B/x', 'reject', new Error('500'))
  assert.equal(seen.data, undefined)
  assert.equal(seen.error.message, '500')
  // Going back paints from the cache at once.
  assert.equal((await h.show('A')).data, 'data A')
})

test('a filter change in one scope keeps the data on screen until its own arrives', async () => {
  const h = harness()
  await h.show('A', 'x')
  await h.settle('A/x', 'resolve', 'first')
  let seen = await h.show('A', 'y')
  assert.deepEqual([seen.data, seen.isLoading, seen.isPrevious], ['first', true, true])
  seen = await h.settle('A/y', 'resolve', 'second')
  assert.deepEqual([seen.data, seen.isPrevious], ['second', false])
  assert.equal((await h.show('A', null)).data, 'second')
  assert.equal((await h.show('B', null)).data, undefined)
})

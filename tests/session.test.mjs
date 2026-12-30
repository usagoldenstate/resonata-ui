import test, { afterEach, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { ApiError } from '../lib/api-error.ts'
import * as apiErrors from '../lib/api-error.ts'
import * as guard from '../lib/unsaved-guard.ts'
import { deferred, loadTsx, rendered } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let removed = []
globalThis.window = { localStorage: { removeItem: key => removed.push(key) } }
const loadApi = () => loadTsx('lib/api.ts', { '@/lib/env': { env: { apiUrl: 'https://api.test/' } }, '@/lib/api-error': apiErrors })
const reply = (status, body = {}) => new Response(JSON.stringify(body), { status })

let sent
beforeEach(() => { sent = []; removed = [] })
afterEach(() => { mock.timers.reset(); mock.restoreAll() })
function answer(handler) {
  mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url, ...init })
    return handler(sent.length, init)
  })
}

test('a 401 is retried once with a new token and goes unnoticed', async () => {
  const api = loadApi()
  let ended = 0
  api.__setClerkTokenGetter(async options => (options?.skipCache ? 'new' : 'old'))
  api.__setUnauthorizedHandler(async () => { ended += 1 })
  answer(call => (call === 1 ? reply(401) : reply(200, { ok: true })))
  assert.deepEqual(await api.api('/x', { method: 'PUT', body: { a: 1 } }), { ok: true })
  assert.deepEqual(sent.map(r => [r.method, r.body, r.headers.Authorization]), [
    ['PUT', '{"a":1}', 'Bearer old'], ['PUT', '{"a":1}', 'Bearer new'],
  ])
  assert.equal(ended, 0)
})

test('parallel requests that stay refused share one sign-out', async () => {
  const api = loadApi()
  let ended = 0
  const signOut = deferred()
  api.__setClerkTokenGetter(async () => 'token')
  api.__setUnauthorizedHandler(() => { ended += 1; return signOut.promise })
  answer(() => reply(401, { detail: 'Signed out' }))
  const calls = [
    ...[1, 2, 3, 4].map(n => api.api(`/x${n}`)), api.fetchCallRecording('c1'),
  ].map(call => call.catch(error => error))
  await new Promise(resolve => setTimeout(resolve, 20))
  signOut.resolve()
  for (const error of await Promise.all(calls)) assert.ok(error instanceof ApiError && error.status === 401)
  assert.equal(sent.length, 10)
  assert.equal(ended, 1)
})

test('no connection to Clerk is not a sign-out; a missing session is', async () => {
  const api = loadApi()
  let ended = 0
  api.__setUnauthorizedHandler(async () => { ended += 1 })
  answer(() => reply(401))
  api.__setClerkTokenGetter(async options => { if (options?.skipCache) throw new TypeError('Failed to fetch'); return 'token' })
  await assert.rejects(api.api('/x'), TypeError)
  assert.equal(ended, 0)
  api.__setClerkTokenGetter(async options => (options?.skipCache ? null : 'token'))
  await assert.rejects(api.api('/x'), { status: 401 })
  assert.equal(ended, 1)
  assert.equal(sent.length, 2)
})

const hang = (_call, init) => new Promise((_, reject) => {
  init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
})
const settled = () => new Promise(resolve => setImmediate(resolve))

test('a hung request ends with a clear message, long work gets longer', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const api = loadApi()
  api.__setClerkTokenGetter(async () => 'token')
  answer(hang)
  const outcome = {}
  const watch = (name, call) => call.catch(error => { outcome[name] = error })
  void watch('plain', api.api('/x'))
  void watch('long', api.api('/research', { timeoutMs: api.LONG_TIMEOUT_MS }))
  await settled()
  mock.timers.tick(5 * 60_000)
  await settled()
  assert.match(apiErrors.describeApiError(outcome.plain), /took too long/)
  assert.equal(outcome.long, undefined)
  mock.timers.tick(10 * 60_000)
  await settled()
  assert.match(outcome.long.message, /took too long/)
})

test('a request the page cancels stays a cancellation', async () => {
  const api = loadApi()
  api.__setClerkTokenGetter(async () => 'token')
  answer(hang)
  const controller = new AbortController()
  const call = api.api('/x', { signal: controller.signal })
  await settled()
  controller.abort()
  await assert.rejects(call, error => apiErrors.isAbortError(error))
})

function layout(page = React.createElement('p', null, 'the page')) {
  const auth = { isLoaded: true, isSignedIn: true, userId: 'a', getToken: async () => 'token' }
  const signedOut = []
  let onUnauthorized
  const Pass = ({ children }) => children
  const Layout = loadTsx('app/(protected)/layout.tsx', {
    '@clerk/nextjs': {
      RedirectToSignIn: () => 'sign-in page',
      useAuth: () => auth,
      useClerk: () => ({ signOut: async options => { signedOut.push(options.redirectUrl); Object.assign(auth, { isSignedIn: false, userId: null }) } }),
    },
    'next/navigation': { usePathname: () => '/', useRouter: () => ({}) },
    '@/lib/unsaved-guard': guard,
    '@/lib/api': { __setClerkTokenGetter() {}, __setUnauthorizedHandler: handler => { onUnauthorized = handler } },
    '@/lib/current-user-context': { CurrentUserProvider: Pass },
    '@/lib/hotel-context': { HotelProvider: Pass, useHotel: () => ({ scope: null, scopeLines: null, loading: false }) },
    '@/components/app-shell-skeleton': { AppShellSkeleton: () => 'skeleton' },
    '@/components/single-hotel-required': { SingleHotelRequired: () => null },
  }).default
  const element = () => React.createElement(Layout, null, page)
  return { auth, signedOut, element, unauthorized: (saving = false) => act(async () => { await onUnauthorized({ saving }) }) }
}

test('an ended session keeps unsaved edits on screen until the user signs in again', async () => {
  for (const noticedBy of ['backend', 'clerk']) {
    const unregister = guard.registerUnsavedGuard(() => 'Unsaved')
    const app = layout()
    let tree
    await act(async () => { tree = create(app.element()) })
    if (noticedBy === 'backend') await app.unauthorized()
    else {
      Object.assign(app.auth, { isSignedIn: false, userId: null })
      await act(async () => tree.update(app.element()))
    }
    assert.match(rendered(tree), /Your session has ended.*the page/)
    assert.deepEqual([app.signedOut, removed], [[], []])
    await act(async () => { tree.root.findAll(n => n.props.children === 'Sign in again' && n.props.onClick)[0].props.onClick() })
    assert.deepEqual(app.signedOut, ['/sign-in'])
    assert.equal(removed.length, 2)
    await act(async () => tree.update(app.element()))
    assert.equal(rendered(tree), 'sign-in page')
    await act(async () => tree.unmount())
    unregister(); removed = []
  }
})

test('unsaved edits come back to the same user and never reach another one', async () => {
  // The copy of SWR the layout loads.
  const { useSWRConfig } = createRequire(import.meta.url)('swr')
  for (const next of ['a', 'b']) {
    let draft, setDraft, cache
    const Editor = () => {
      ;[draft, setDraft] = React.useState('')
      cache = useSWRConfig().cache
      React.useEffect(() => guard.registerUnsavedGuard(() => (draft ? 'Unsaved' : null)), [draft])
      return React.createElement('p', null, `draft: ${draft}`)
    }
    const app = layout(React.createElement(Editor))
    let tree
    const show = async auth => { Object.assign(app.auth, auth); await act(async () => tree.update(app.element())) }
    await act(async () => { tree = create(app.element()) })
    await act(async () => setDraft('typed by a'))
    const cacheOfA = cache
    cache.set('/calls', { data: 'loaded by a' })

    await show({ isSignedIn: false, userId: null })
    assert.match(rendered(tree), /Your session has ended.*draft: typed by a/)
    // Signed in again from another tab.
    await show({ isSignedIn: true, userId: next })
    if (next === 'a') {
      assert.match(rendered(tree), /draft: typed by a/)
      assert.equal(cache, cacheOfA)
    } else {
      assert.equal(rendered(tree).trim(), 'draft:')
      assert.equal(cache.get('/calls'), undefined)
      assert.equal(guard.getUnsavedMessage(), null)
    }
    await act(async () => tree.unmount())
  }
})

test('a refused request says whether it was a save', async () => {
  const api = loadApi()
  const attempts = []
  api.__setClerkTokenGetter(async () => 'token')
  api.__setUnauthorizedHandler(async attempt => { attempts.push(attempt) })
  answer(() => reply(401))
  await assert.rejects(api.api('/x'), { status: 401 })
  await assert.rejects(api.api('/x', { method: 'PUT', body: {} }), { status: 401 })
  assert.deepEqual(attempts, [{ saving: false }, { saving: true }])
})

test('after "Stay on this page" only a save asks again, until signed in again', async () => {
  const unregister = guard.registerUnsavedGuard(() => 'Unsaved')
  const app = layout()
  let tree
  const show = async auth => { Object.assign(app.auth, auth); await act(async () => tree.update(app.element())) }
  const stay = () => act(async () => { tree.root.find(n => n.props.onStay).props.onStay() })
  const asked = () => /Your session has ended/.test(rendered(tree))
  await act(async () => { tree = create(app.element()) })

  await app.unauthorized()
  assert.ok(asked())
  await stay()
  assert.ok(!asked())
  await app.unauthorized()
  assert.ok(!asked())
  // Clerk noticing the same ended session is not news either.
  await show({ isSignedIn: false, userId: null })
  assert.match(rendered(tree), /the page/)
  assert.ok(!asked())
  await app.unauthorized(true)
  assert.ok(asked())
  await stay()

  await show({ isSignedIn: true, userId: 'a' })
  await app.unauthorized()
  assert.ok(asked())
  assert.deepEqual(app.signedOut, [])
  await act(async () => tree.unmount())
  unregister()
})

test('an ended session without edits goes straight to sign-in', async () => {
  const app = layout()
  let tree
  await act(async () => { tree = create(app.element()) })
  await app.unauthorized()
  assert.deepEqual(app.signedOut, ['/sign-in'])
  await act(async () => tree.update(app.element()))
  assert.equal(rendered(tree), 'sign-in page')
  await act(async () => tree.unmount())
})

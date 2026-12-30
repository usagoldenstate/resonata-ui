import test, { afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import * as apiErrors from '../lib/api-error.ts'
import * as guard from '../lib/unsaved-guard.ts'
import { button, loadTsx, rendered } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = { addEventListener() {}, removeEventListener() {} }
const mounted = []
afterEach(async () => {
  for (const tree of mounted.splice(0)) await act(async () => tree.unmount())
  mock.restoreAll()
})

// A backend with one knowledge base; `current` is null for one without revisions.
function backend(current = 'r1') {
  const state = { current, text: 'stored', saves: [] }
  mock.method(globalThis, 'fetch', async (_url, init) => {
    const headers = () => (state.current ? { 'X-Knowledge-Revision': state.current } : {})
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body)
      state.saves.push(body)
      if (state.current && body.revision !== state.current) {
        return new Response(JSON.stringify({ detail: 'Someone else saved.' }), { status: 409 })
      }
      state.text = body.entries[0].content
      if (state.current) state.current += '+'
    }
    return new Response(JSON.stringify([{ topic: 'hours', content: state.text, structured_content: { id: 'hours', text: state.text } }]), { headers: headers() })
  })
  return state
}
const api = () => loadTsx('lib/api.ts', { '@/lib/env': { env: { apiUrl: 'https://api.test' } }, '@/lib/api-error': apiErrors })

async function openEditor() {
  const Page = loadTsx('app/(protected)/knowledge-base/page.tsx', {
    '@/lib/api': api(), '@/lib/api-error': apiErrors, '@/lib/unsaved-guard': guard,
    '@/components/sidebar': { Sidebar: () => null },
    'next/navigation': { useSearchParams: () => new URLSearchParams() },
    '@/lib/hotel-context': { useHotel: () => ({ hotelId: 'h1', hotels: [], loading: false, accessState: 'ok' }) },
    '@/lib/current-user-context': { useCurrentUser: () => ({ isPlatformAdmin: false }) },
    '@/lib/research': {},
    '@/lib/knowledge-serialize': {
      entriesToSections: entries => entries.map(e => e.structured_content),
      sectionsToEntries: sections => sections.map(s => ({ topic: s.id, content: s.text, structured_content: s })),
    },
    '@/components/knowledge-base/knowledge-base-tab': {
      emptyKnowledgeBase: { sections: [] }, defaultSections: () => [],
      KnowledgeBaseTab: ({ data, setData }) => React.createElement('textarea', {
        value: data.sections[0]?.text ?? '',
        onChange: text => setData(prev => ({ ...prev, sections: [{ id: 'hours', text }] })),
      }),
    },
  }).default
  let tree
  await act(async () => { tree = create(React.createElement(Page)) })
  mounted.push(tree)
  const editor = () => tree.root.findByType('textarea').props
  return {
    tree, text: () => editor().value,
    type: text => act(async () => { editor().onChange(text) }),
    click: label => act(async () => { button(tree, label).props.onClick() }),
  }
}

test('two saves in a row send the revision each was made from', async () => {
  const server = backend()
  const page = await openEditor()
  await page.type('first')
  await page.click('Save')
  await page.type('second')
  await page.click('Save')
  assert.deepEqual(server.saves.map(s => s.revision), ['r1', 'r1+'])
  assert.equal(server.text, 'second')
})

test('a save from an older copy keeps the edits and offers a reload', async () => {
  const server = backend()
  const page = await openEditor()
  await page.type('mine')
  Object.assign(server, { current: 'r2', text: 'theirs' })
  await page.click('Save')
  assert.equal(page.text(), 'mine')
  assert.match(rendered(page.tree), /Someone else saved\./)
  await page.click('Save')
  assert.deepEqual(server.saves.map(s => s.revision), ['r1', 'r1'])
  await page.click('Reload and discard my edits')
  assert.equal(page.text(), 'theirs')
  await page.type('merged')
  await page.click('Save')
  assert.equal(server.text, 'merged')
})

test('saves still work with a backend that sends no revision', async () => {
  const server = backend(null)
  const page = await openEditor()
  await page.type('mine')
  await page.click('Save')
  assert.deepEqual(Object.keys(server.saves[0]), ['entries'])
  assert.equal(server.text, 'mine')
})

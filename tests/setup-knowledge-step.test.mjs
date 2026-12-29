import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { button, loadTsx, rendered } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const mounted = []
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()) })

const stored = { entries: [{ topic: 'hours' }, { topic: 'pets' }], revision: 'r1' }

// `loads` answers each read of the knowledge base in turn; an Error rejects.
async function openWithDraft(loads) {
  const saves = []
  class ApiError extends Error {}
  const { KnowledgeStep } = loadTsx('components/hotel-setup/knowledge-step.tsx', {
    '@/lib/api': {
      ApiError,
      fetchHotelKnowledge: async () => {
        const next = loads.shift()
        if (next instanceof Error) throw next
        return next
      },
      replaceHotelKnowledge: async (_id, _entries, revision) => { saves.push(revision); return stored },
      patchSetupProgress: async () => {},
    },
    '@/lib/knowledge-serialize': { sectionsToEntries: () => [] },
    '@/lib/research': { researchProperty: async () => ({ sections: [{ id: 's', title: 'S', fields: [] }] }) },
    '@/components/knowledge-base/knowledge-base-tab': { defaultSections: () => [] },
    '@/components/hotel-setup/shared': {
      Field: ({ children }) => children, Notice: ({ children }) => React.createElement('p', null, children),
      StepCard: ({ children }) => children, StepNav: () => null,
      describeApiError: e => e.message, isAbortError: () => false,
    },
    'next/link': { __esModule: true, default: ({ children }) => children },
  })
  const ctx = { hotelId: 'h1', detail: { display_name: 'H' }, reload: async () => {}, goNext() {}, goBack() {}, hasBack: true }
  let tree
  await act(async () => { tree = create(React.createElement(KnowledgeStep, { ctx })) })
  mounted.push(tree)
  await act(async () => tree.root.findByType('input').props.onChange({ target: { value: 'https://hotel.test' } }))
  await act(async () => { button(tree, 'Research').props.onClick() })
  return { tree, saves, save: () => button(tree, 'Save to knowledge base'), click: label => act(async () => { button(tree, label).props.onClick() }) }
}

test('a knowledge base that could not be read cannot be replaced until it is', async () => {
  const page = await openWithDraft([new Error('503'), new Error('503 again'), stored])
  assert.equal(page.save().props.disabled, true)
  assert.match(rendered(page.tree), /saving is off.*503/)
  await page.click('Try again')
  assert.equal(page.save().props.disabled, true)
  assert.match(rendered(page.tree), /503 again/)

  await page.click('Try again')
  assert.equal(page.save().props.disabled, false)
  assert.match(rendered(page.tree), /already has 2 saved knowledge entries/)
  await page.click('Save to knowledge base')
  assert.deepEqual(page.saves, ['r1'])
})

test('an empty knowledge base can be filled straight away', async () => {
  const page = await openWithDraft([{ entries: [], revision: 'empty' }])
  assert.equal(page.save().props.disabled, false)
  await page.click('Save to knowledge base')
  assert.deepEqual(page.saves, ['empty'])
})

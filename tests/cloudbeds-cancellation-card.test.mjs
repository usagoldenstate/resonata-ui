import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import * as guard from '../lib/unsaved-guard.ts'
import * as apiErrors from '../lib/api-error.ts'
import { button, loadTsx, rendered } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = { location: { hash: '' }, addEventListener() {}, removeEventListener() {} }
const mounted = []
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()) })

const common = {
  phone_cancellation: true, allowed_sources: [{ id: 's-1', name: 'Direct' }], allowed_rate_ids: ['1'],
  catalog_verified_at: '2026-12-31T00:00:00Z',
}
const LEGACY = {
  ...common, policy_mode: 'legacy', free_until_days_before_arrival: 2, free_until_time: '18:00',
  policy_details: 'Then one night.',
}
const SMART = {
  ...common, policy_mode: 'smart', free_until_days_before_arrival: null, free_until_time: null,
  policy_details: '',
}

async function mount(saved) {
  const sent = []
  const setup = next => ({
    ready: !!next, saved: next, deposit_policy: 'Card on file.', legacy_cancel_policy: '',
    validation_errors: [], catalogs: { sources: [{ id: 's-1', name: 'Direct', third_party: false, active: true }] },
  })
  const { CloudbedsCancellationCard } = loadTsx('components/cloudbeds-cancellation-card.tsx', {
    '@/lib/unsaved-guard': guard,
    '@/lib/api-error': apiErrors,
    '@/components/rate-mapping': { RatePicker: () => null },
    sonner: { toast: { success() {}, error() {} } },
    '@/lib/api': {
      fetchCloudbedsCancellationSetup: async () => setup(saved),
      saveCloudbedsCancellationSetup: async (_hotel, body) => {
        sent.push(body)
        return setup(body.policy_mode === 'smart' ? SMART : LEGACY)
      },
    },
  })
  let tree
  await act(async () => { tree = create(React.createElement(CloudbedsCancellationCard, { hotelId: 'h1' })) })
  mounted.push(tree)
  const choose = mode => act(async () => {
    tree.root.findAll(n => typeof n.type === 'string' && n.props.onValueChange)[0].props.onValueChange(mode)
  })
  const typed = () => tree.root.findAll(n => n.type === 'input' && n.props['aria-label'] === 'Days before arrival')
  const save = () => act(async () => { button(tree, 'Save policy').props.onClick() })
  return { tree, sent, choose, typed, save }
}

test('Smart Policies hides the typed rule and never sends it', async () => {
  const card = await mount(LEGACY)
  assert.equal(card.typed().length, 1)
  assert.match(rendered(card.tree), /Free cancellation until 2 days before arrival at 6 PM\. Then one night\./)
  await card.choose('smart')
  assert.equal(card.typed().length, 0)
  const text = rendered(card.tree)
  assert.match(text, /determined from the policy attached to each Cloudbeds reservation/)
  assert.doesNotMatch(text, /6 PM|Then one night/)
  assert.match(guard.getUnsavedMessage(), /cancellation and deposit/)
  await card.save()
  assert.deepEqual(card.sent, [{
    policy_mode: 'smart', phone_cancellation: true, allowed_source_ids: ['s-1'],
    allowed_rate_ids: ['1'], deposit_policy: 'Card on file.',
  }])
  assert.equal(guard.getUnsavedMessage(), null)
})

test('looking at the other source and going back is not an edit', async () => {
  const card = await mount(LEGACY)
  await card.choose('smart')
  await card.choose('legacy')
  assert.equal(card.typed()[0].props.value, '2')
  assert.equal(guard.getUnsavedMessage(), null)
  await card.save()
  assert.equal(card.sent[0].free_until_days_before_arrival, 2)
  assert.equal(card.sent[0].policy_details, 'Then one night.')
})

test('a hotel-defined rule needs its deadline before it can be saved', async () => {
  const card = await mount(SMART)
  assert.equal(button(card.tree, 'Save policy').props.disabled, false)
  await card.choose('legacy')
  assert.equal(button(card.tree, 'Save policy').props.disabled, true)
  assert.match(rendered(card.tree), /Still needed: a free-cancellation deadline/)
})

test('a new hotel must choose a source', async () => {
  const card = await mount(null)
  assert.equal(button(card.tree, 'Save policy').props.disabled, true)
  assert.match(rendered(card.tree), /Still needed: a cancellation policy source/)
  assert.equal(card.typed().length, 0)
})

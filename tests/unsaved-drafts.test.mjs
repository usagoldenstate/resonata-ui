import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { draftKey, mergeRoomDrafts } from '../lib/drafts.ts'
import { ApiError } from '../lib/api-error.ts'
import * as guard from '../lib/unsaved-guard.ts'
import * as apiErrors from '../lib/api-error.ts'
import { button, loadTsx, rendered } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = { location: { hash: '' }, addEventListener() {}, removeEventListener() {} }
globalThis.requestAnimationFrame = callback => setTimeout(callback, 0)
globalThis.cancelAnimationFrame = clearTimeout
// Radix only runs its layout effects when there is a document.
globalThis.document = { addEventListener() {}, removeEventListener() {} }
const mounted = []
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()) })
let toasts = []
const shared = {
  '@/lib/unsaved-guard': guard,
  '@/lib/api-error': apiErrors,
  sonner: { toast: { success: text => toasts.push(text), error: text => toasts.push(text) } },
}
async function mount(element) {
  toasts = []
  let tree
  await act(async () => { tree = create(element) })
  mounted.push(tree)
  return tree
}

test('a draft key ignores the order things were ticked in', () => {
  assert.equal(draftKey([new Set(['b', 'a']), 'x']), draftKey([new Set(['a', 'b']), 'x']))
  assert.notEqual(draftKey([new Set(['a'])]), draftKey([new Set(['a', 'b'])]))
})

test('a refreshed room list keeps only edited descriptions', () => {
  const room = (id, text) => ({ room_type_id: id, operator_description: text })
  assert.deepEqual(
    mergeRoomDrafts(
      { king: 'typed', queen: 'old', gone: 'typed' },
      [room('king', null), room('queen', 'old'), room('gone', null)],
      [room('king', 'from server'), room('queen', 'new'), room('suite', null)],
    ),
    { king: 'typed', queen: 'new', suite: '' },
  )
})

function roomMapping() {
  const server = { king: 'King text', queen: 'Queen text' }
  const state = { server, fail: null }
  const api = async (path, opts = {}) => {
    if (opts.method && state.fail) throw state.fail
    if (opts.method === 'PUT') {
      const id = path.split('/').at(-1)
      server[id] = opts.body.description.trim()
      return row(id)
    }
    if (opts.method === 'POST') return {}
    return { supported: true, rooms: Object.keys(server).map(row) }
  }
  const row = id => ({ room_type_id: id, room_name: id, cached_description: null, operator_description: server[id] })
  const { RoomMappingTab } = loadTsx('components/knowledge-base/room-mapping-tab.tsx', { ...shared, '@/lib/api': { api } })
  return { state, element: React.createElement(RoomMappingTab, { hotelId: 'h1' }) }
}
const texts = tree => tree.root.findAllByType('textarea').map(node => node.props.value)
const type = (tree, index, value) =>
  act(async () => { tree.root.findAllByType('textarea')[index].props.onChange({ target: { value } }) })
const click = (tree, label) => act(async () => { button(tree, label).props.onClick({ stopPropagation() {} }) })

test('refreshing room mapping keeps an unsaved description and updates the rest', async () => {
  const { state, element } = roomMapping()
  const tree = await mount(element)
  assert.equal(guard.getUnsavedMessage(), null)
  await type(tree, 0, 'My draft')
  assert.match(guard.getUnsavedMessage(), /room descriptions/)
  Object.assign(state.server, { queen: 'Queen from PMS', suite: 'Suite text' })
  await click(tree, 'Refresh from PMS')
  assert.deepEqual(texts(tree), ['My draft', 'Queen from PMS', 'Suite text'])

  state.fail = new ApiError(502, 'url', 'Bad gateway', { detail: 'The PMS did not answer.' })
  await click(tree, 'Refresh from PMS')
  assert.deepEqual(toasts, ['The PMS did not answer.'])
  assert.equal(texts(tree)[0], 'My draft')

  state.fail = null
  await type(tree, 0, 'My draft ')
  await act(async () => { tree.root.findAllByType('button').find(b => b.props.disabled === false && /^Save/.test(String([b.props.children].flat().at(-1)))).props.onClick() })
  assert.equal(texts(tree)[0], 'My draft')
  assert.equal(guard.getUnsavedMessage(), null)
})

test('the setup cards ask before losing an edit, and stay quiet without one', async () => {
  const catalogs = {
    cancellation_reasons: [], reasons: [], guarantees: [], origins: [],
    sources: [{ id: 's-1', name: 'Direct', third_party: false }],
  }
  const saved = {
    allowed_sources: [{ id: 's-1' }], allowed_rate_ids: ['1', '2'], allowed_changes: ['guests', 'dates'],
    free_until_days_before_arrival: 2, free_until_time: '18:00', phone_cancellation: true,
  }
  const setup = { ready: true, saved, deposit_policy: '', validation_errors: [], catalogs }
  const { CloudbedsReservationChangeCard } = loadTsx('components/cloudbeds-reservation-change-card.tsx', {
    ...shared, '@/lib/api': { fetchCloudbedsReservationChangeSetup: async () => setup },
  })
  const tree = await mount(React.createElement(CloudbedsReservationChangeCard, { hotelId: 'h1' }))
  assert.doesNotMatch(rendered(tree), /Loading/)
  assert.equal(guard.getUnsavedMessage(), null)
  const box = () => tree.root.findAll(n => n.type === 'input' && n.props.type === 'checkbox')[0]
  await act(async () => { box().props.onChange() })
  assert.match(guard.getUnsavedMessage(), /reservation-change setup/)
  await act(async () => { box().props.onChange() })
  assert.equal(guard.getUnsavedMessage(), null)
})

test('blocked dates ask before losing an edit, and stay quiet without one', async () => {
  const { SelfServiceBlockedDatesCard } = loadTsx('components/self-service-blocked-dates-card.tsx', { ...shared, '@/lib/api': {} })
  const tree = await mount(React.createElement(SelfServiceBlockedDatesCard, {
    hotelId: 'h1', invalid: false, onSaved() {},
    saved: [{ check_in_from: '2030-01-01', check_in_through: '2030-01-02', note: null }],
  }))
  assert.equal(guard.getUnsavedMessage(), null)
  const date = tree.root.findAll(n => n.type === 'input')[0]
  await act(async () => { date.props.onChange({ target: { value: '2030-01-03' } }) })
  assert.match(guard.getUnsavedMessage(), /blocked dates/)
})

test('settings keeps an opened tab mounted and opens the Advanced cards only on demand', async () => {
  let catalogReads = 0
  const mountLog = []
  const Page = loadTsx('app/(protected)/settings/page.tsx', {
    ...shared,
    '@/components/ui/tabs': loadTsx('components/ui/tabs.tsx'),
    '@/components/sidebar': { Sidebar: () => null },
    '@/lib/hotel-context': { useHotel: () => ({ hotelId: 'h1', hotels: [], accessState: 'ok', refresh: async () => {} }) },
    '@/lib/current-user-context': { useCurrentUser: () => ({ isPlatformAdmin: true }) },
    '@/lib/api': {
      fetchOrganizations: async () => [],
      fetchHotelDetail: async () => ({
        hotel_id: 'h1', display_name: 'Hotel', timezone: 'UTC', currency: 'USD', lines: 'reservations', pms_provider: 'opera',
      }),
      fetchOperaCancellationSetup: async () => { catalogReads += 1; return null },
    },
    '@/components/opera-reservation-change-card': { OperaReservationChangeCard: () => null },
    '@/components/hotel-setup/setup-health-card': { SetupHealthCard: () => null },
    '@/components/self-service-blocked-dates-card': {
      SelfServiceBlockedDatesCard: () => {
        React.useEffect(() => { mountLog.push('mount'); return () => mountLog.push('unmount') }, [])
        return null
      },
    },
  }).default
  const tree = await mount(React.createElement(Page))
  const open = label => act(async () => {
    tree.root.findAll(n => n.type === 'button' && n.props.role === 'tab' && n.props.children === label)[0]
      .props.onMouseDown({ button: 0, ctrlKey: false, preventDefault() {} })
  })
  assert.deepEqual([catalogReads, mountLog], [0, ['mount']])
  await open('Advanced')
  assert.deepEqual([catalogReads, mountLog], [1, ['mount']])
  await open('Hotel details')
  await open('Advanced')
  assert.deepEqual([catalogReads, mountLog], [1, ['mount']])
  assert.equal(guard.getUnsavedMessage(), null)
})

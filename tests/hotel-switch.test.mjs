import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { button, deferred, loadTsx, rendered } from './helpers/load-tsx.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = { location: { hash: '' }, addEventListener() {}, removeEventListener() {}, confirm: () => true }
const mounted = []
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()) })

const hotels = ['a', 'b'].map(id => ({ hotel_id: id, display_name: `Hotel ${id.toUpperCase()}` }))
let selected = 'a'
const contexts = {
  '@/components/sidebar': { Sidebar: () => null },
  '@/lib/hotel-context': { useHotel: () => ({ hotelId: selected, hotels, loading: false, accessState: 'ok', refresh: async () => {} }) },
  '@/lib/current-user-context': { useCurrentUser: () => ({ isPlatformAdmin: false }) },
  sonner: { toast: { success() {}, error() {}, info() {} } },
}

// Requests stay open until the test settles them, even when they are cancelled.
function requests() {
  const open = new Map()
  const start = key => { const d = deferred(); open.set(key, d); return d.promise }
  const settle = (key, how, value) => act(async () => { open.get(key)[how](value) })
  return { open, start, settle }
}
async function mount(render) {
  selected = 'a'
  let tree
  await act(async () => { tree = create(render()) })
  mounted.push(tree)
  return { tree, switchTo: id => act(async () => { selected = id; tree.update(render()) }) }
}

const detail = (id, name = `Hotel ${id.toUpperCase()}`) => ({
  hotel_id: id, display_name: name, timezone: 'America/New_York', currency: 'USD', lines: 'reservations',
  email_from: null, pms_provider: 'opera',
})
function settings() {
  const net = requests()
  const saves = []
  const Page = loadTsx('app/(protected)/settings/page.tsx', {
    ...contexts,
    '@/lib/api': {
      fetchHotelDetail: id => net.start(`load ${id}`),
      updateHotelOperatorSettings: (id, body) => { saves.push([id, body]); return net.start(`save ${id}`) },
    },
    '@/components/self-service-blocked-dates-card': { SelfServiceBlockedDatesCard: () => null },
  }).default
  return { ...net, saves, render: () => React.createElement(Page) }
}
const nameInput = tree => tree.root.findAll(n => n.type === 'input' && /Hotel|Edited/.test(n.props.value ?? ''))[0]

test('settings: a late save for the last hotel leaves the new form unchanged', async () => {
  const page = settings()
  const { tree, switchTo } = await mount(page.render)
  await page.settle('load a', 'resolve', detail('a'))
  await act(async () => nameInput(tree).props.onChange({ target: { value: 'Edited A' } }))
  await act(async () => { button(tree, 'Save all settings').props.onClick() })
  assert.deepEqual(page.saves, [['a', { display_name: 'Edited A' }]])
  await switchTo('b')
  await page.settle('load b', 'resolve', detail('b'))
  await page.settle('save a', 'resolve', detail('a', 'Edited A'))
  assert.equal(nameInput(tree).props.value, 'Hotel B')
  assert.equal(button(tree, 'Save all settings').props.disabled, true)
})

test('settings: a hotel that fails to load can only be retried', async () => {
  const page = settings()
  const { tree, switchTo } = await mount(page.render)
  await page.settle('load a', 'resolve', detail('a'))
  await act(async () => nameInput(tree).props.onChange({ target: { value: 'Edited A' } }))
  await switchTo('b')
  await page.settle('load b', 'reject', new Error('Not available'))
  assert.match(rendered(tree), /Not available/)
  const save = button(tree, 'Save all settings')
  assert.equal(save.props.disabled, true)
  await act(async () => { save.props.onClick() })
  assert.deepEqual(page.saves, [])
  await act(async () => { button(tree, 'Try again').props.onClick() })
  await page.settle('load b', 'resolve', detail('b'))
  assert.equal(nameInput(tree).props.value, 'Hotel B')
})

test('room mapping: a late load for the last hotel is ignored', async () => {
  const net = requests()
  const Page = loadTsx('app/(protected)/room-mapping/page.tsx', {
    ...contexts, '@/lib/api': { api: path => net.start(path) },
  }).default
  const { tree, switchTo } = await mount(() => React.createElement(Page))
  const path = id => `/api/v1/admin/hotels/${id}/room-types`
  const rooms = name => ({ supported: true, rooms: [{ room_type_id: name, room_name: name, operator_description: null, cached_description: null }] })
  await switchTo('b')
  await net.settle(path('b'), 'resolve', rooms('Room of B'))
  await net.settle(path('a'), 'resolve', rooms('Room of A'))
  assert.match(rendered(tree), /Room of B/)
  assert.doesNotMatch(rendered(tree), /Room of A/)
})

test('booking engine: late reloads and saves for the last hotel are ignored', async () => {
  const net = requests()
  const { BookingEnginePanel } = loadTsx('components/booking-engine-panel.tsx', {
    ...contexts,
    '@/lib/api': {
      fetchBookingEngineState: id => net.start(`load ${id}`),
      fetchBookingEnginePmsCatalog: async () => ({ room_types: [], rates: [], rate_plans: [] }),
      updateBookingEngineConfig: id => net.start(`save ${id}`),
    },
  })
  const { tree, switchTo } = await mount(() => React.createElement(BookingEnginePanel))
  const engine = id => ({
    booking_engine_provider: 'p3', configurable: true, config_valid: true, config_error: null,
    config: { base_url: `https://${id}.test`, p3_hotel_id: id },
  })
  const url = () => tree.root.findAll(n => n.type === 'input' && /\.test$/.test(n.props.value ?? ''))[0]
  await net.settle('load a', 'resolve', engine('a'))
  await act(async () => url().props.onChange({ target: { value: 'https://edited.test' } }))
  await act(async () => { button(tree, 'Save').props.onClick() })
  await switchTo('b')
  await net.settle('load b', 'resolve', engine('b'))
  await net.settle('save a', 'resolve', engine('a'))
  assert.equal(url().props.value, 'https://b.test')

  await switchTo('a')
  await net.settle('load a', 'resolve', engine('a'))
  await act(async () => { button(tree, 'Reload').props.onClick() })
  await switchTo('b')
  await net.settle('load b', 'resolve', engine('b'))
  await net.settle('load a', 'resolve', engine('a'))
  assert.equal(url().props.value, 'https://b.test')
})

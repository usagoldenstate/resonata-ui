import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyDecisions,
  previewChanges,
  buildReviewItems,
  defaultDecision,
  documentConflict,
  needsVerification,
  isBulkSelectable,
  willChange,
} from '../lib/kb-documents.ts'
import { renderSectionContent } from '../lib/knowledge-serialize.ts'

const field = (key, label, value = '', extra = {}) => ({
  key, label, value, confidence: value ? 'likely' : 'missing', source: value ? 'website' : null,
  critical: false, edited: false, ...extra,
})

const sections = () => [
  { id: 'checkin', title: 'Check-in', fields: [field('cin', 'Check-In Time', '3 PM'), field('cout', 'Check-Out Time'), field('pets', 'Pets', 'No pets.')] },
  {
    id: 'dining', title: 'Dining', type: 'catalog',
    schema: [{ key: 'name', label: 'Venue Name' }, { key: 'hours', label: 'Hours' }, { key: 'reservations', label: 'Reservations', type: 'boolean' }],
    items: [{ id: 'd1', name: 'Rose Tavern', hours: '5-9 PM', reservations: false, conf: 'confirmed', src: 'website' }],
    meta: [field('roomService', 'Room Service')],
  },
  {
    id: 'pool', title: 'Pool', type: 'pool',
    pools: [{ id: 'p0', name: '', poolType: '', heated: false, hours: '', hotTub: false, poolsideService: false, poolBar: false, cabanas: false, cabanaSurcharge: '', otherInfo: '' }],
    fields: [],
  },
]

const prop = (over = {}) => ({
  section_id: 'checkin', field: null, row: null, page: 2, heading: null, quote: 'q',
  quote_verified: true, audience: 'guest', internal_reason: null, ...over,
})
const f = (key, label, value, in_meta = false) => ({ key, label, value, in_meta })
const file = (fileName, proposals) => ({ fileName, result: { document_name: fileName, document_type: 'pdf', page_count: 3, proposals, warnings: [] } })

const byId = (items) => Object.fromEntries(items.map((i) => [i.id, i]))

test('fields are sorted into new, conflict and already there', () => {
  const items = buildReviewItems([file('Handbook.pdf', [
    prop({ field: f('cin', 'Check-In Time', '4 PM') }),
    prop({ field: f('cout', 'Check-Out Time', '11 AM') }),
    prop({ field: f('pets', 'Pets', 'no pets') }),
    prop({ field: f(null, 'Late fee', '$40') }),
  ])], sections())
  const m = byId(items)
  assert.equal(m['g|checkin|cin'].status, 'conflict')
  assert.equal(m['g|checkin|cin'].current, '3 PM')
  assert.equal(m['g|checkin|cout'].status, 'new')
  assert.equal(m['g|checkin|pets'].status, 'same')
  assert.equal(m['g|checkin|new:late fee'].status, 'new')
  assert.equal(m['g|checkin|new:late fee'].fieldKey, null)
})

test('different readings of one target become alternatives; internal ones stay apart', () => {
  const items = buildReviewItems([
    file('A.pdf', [prop({ field: f('cout', 'Check-Out Time', '11 AM'), page: 1 })]),
    file('B.docx', [
      prop({ field: f('cout', 'Check-Out Time', '11 am.'), page: null, heading: 'Times' }),
      prop({ field: f('cout', 'Check-Out Time', 'Noon'), page: null, heading: 'Times' }),
      prop({ field: f('cout', 'Check-Out Time', 'Code 1234'), audience: 'internal', internal_reason: 'Door code' }),
    ]),
  ], sections())
  const m = byId(items)
  const guest = m['g|checkin|cout']
  assert.deepEqual(guest.candidates.map((c) => [c.value, c.fileName, c.location]), [['11 AM', 'A.pdf', 'p. 1'], ['Noon', 'B.docx', '“Times”']])
  assert.equal(isBulkSelectable(guest), false) // two readings: the operator picks
  const internal = m['i|checkin|cout']
  assert.equal(internal.internal, true)
  assert.equal(internal.candidates[0].internalReason, 'Door code')
  assert.equal(isBulkSelectable(internal), false)
})

test('select all new skips conflicts, internal items and unverified quotes', () => {
  const items = buildReviewItems([file('A.pdf', [
    prop({ field: f('cout', 'Check-Out Time', '11 AM') }),
    prop({ field: f(null, 'Spa', 'Open daily'), quote_verified: false }),
    prop({ field: f(null, 'Gym', '24 hours'), quote_verified: null }),
    prop({ field: f('cin', 'Check-In Time', '4 PM') }),
  ])], sections())
  assert.deepEqual(items.filter(isBulkSelectable).map((i) => i.id), ['g|checkin|cout'])
})

test('rows match existing rows by name and compare cell by cell', () => {
  const items = buildReviewItems([file('A.pdf', [
    prop({ section_id: 'dining', row: { name: 'rose tavern', values: { hours: '5-10 PM', reservations: true } } }),
    prop({ section_id: 'dining', row: { name: 'Dockside Cafe', values: { hours: '7-2' } } }),
  ])], sections())
  const tavern = items.find((i) => i.kind === 'row' && i.existingId === 'd1')
  assert.equal(tavern.name, 'Rose Tavern')
  assert.equal(tavern.status, 'conflict')
  assert.deepEqual(tavern.cells.map((c) => [c.column, c.status, c.current]), [['hours', 'conflict', '5-9 PM'], ['reservations', 'new', false]])
  const cafe = items.find((i) => i.kind === 'row' && i.name === 'Dockside Cafe')
  assert.equal(cafe.status, 'new')
  assert.equal(cafe.existingId, null)
})

test('accepting writes document metadata that stays out of the agent text', () => {
  const s = sections()
  const items = buildReviewItems([file('Handbook.pdf', [
    prop({ field: f('cin', 'Check-In Time', '4 PM'), page: 4 }),
    prop({ field: f('cout', 'Check-Out Time', '11 AM'), page: 4 }),
    prop({ field: f(null, 'Late fee', '$40'), page: 5 }),
    prop({ section_id: 'dining', field: f('roomService', 'Room Service', '24 hours', true) }),
    prop({ section_id: 'dining', row: { name: 'Rose Tavern', values: { hours: '5-10 PM', reservations: true } } }),
    prop({ section_id: 'dining', row: { name: 'Dockside Cafe', values: { hours: '7-2' } }, page: 3 }),
    prop({ section_id: 'pool', row: { name: 'Lake Pool', values: { heated: true, hours: '9-9' } } }),
  ])], s)
  const decisions = Object.fromEntries(items.map((i) => [i.id, { ...defaultDecision(i), selected: true }]))
  decisions['g|checkin|cin'].mode = 'append'
  decisions['g|dining|row:rose tavern'].cells.hours.mode = 'replace'
  decisions['g|checkin|cout'].value = '11:00 AM' // edited before accepting

  let n = 0
  const { sections: out, applied } = applyDecisions(s, items, decisions, () => String(n++))
  assert.equal(applied, 7)
  const checkin = out.find((x) => x.id === 'checkin')
  const cin = checkin.fields.find((x) => x.key === 'cin')
  assert.deepEqual(
    [cin.value, cin.confidence, cin.edited, cin.source, cin.sourceRef],
    ['3 PM; 4 PM', 'confirmed', true, 'document', 'Handbook.pdf, p. 4'],
  )
  assert.equal(checkin.fields.find((x) => x.key === 'cout').value, '11:00 AM')
  const late = checkin.fields.find((x) => x.label === 'Late fee')
  assert.deepEqual([late.key, late.custom, late.sourceRef], ['checkin_doc_0', true, 'Handbook.pdf, p. 5'])

  const dining = out.find((x) => x.id === 'dining')
  assert.equal(dining.meta[0].value, '24 hours')
  assert.deepEqual(
    [dining.items[0].hours, dining.items[0].reservations, dining.items[0].src, dining.items[0].srcRef],
    ['5-10 PM', true, 'document', 'Handbook.pdf, p. 2'],
  )
  assert.deepEqual(
    [dining.items[1].name, dining.items[1].hours, dining.items[1].reservations, dining.items[1].src],
    ['Dockside Cafe', '7-2', '', 'document'],
  )
  const pool = out.find((x) => x.id === 'pool')
  assert.equal(pool.pools.length, 1) // filled the blank starter card
  assert.deepEqual([pool.pools[0].id, pool.pools[0].name, pool.pools[0].heated, pool.pools[0].src], ['p0', 'Lake Pool', true, 'document'])

  const text = out.map(renderSectionContent).join('\n')
  assert.ok(text.includes('Check-In Time: 3 PM; 4 PM'))
  assert.ok(!text.includes('Handbook'))
  assert.ok(!text.includes('document'))
})

test('nothing changes unless chosen; keep current is a no-op', () => {
  const s = sections()
  const items = buildReviewItems([file('A.pdf', [prop({ field: f('cin', 'Check-In Time', '4 PM') }), prop({ field: f('cout', 'Check-Out Time', '11 AM') })])], s)
  const untouched = Object.fromEntries(items.map((i) => [i.id, defaultDecision(i)]))
  assert.equal(items.some((i) => willChange(i, untouched[i.id])), false)
  const keep = { ...untouched, 'g|checkin|cin': { ...untouched['g|checkin|cin'], selected: true } }
  const { sections: out, applied } = applyDecisions(s, items, keep)
  assert.equal(applied, 0)
  assert.equal(out, s)
})

test('unknown sections are ignored and the editor state is not mutated', () => {
  const s = sections()
  const before = JSON.stringify(s)
  const items = buildReviewItems([file('A.pdf', [prop({ section_id: 'gone', field: f(null, 'X', 'y') }), prop({ field: f('cout', 'Check-Out Time', '11 AM') })])], s)
  assert.deepEqual(items.map((i) => i.id), ['g|checkin|cout'])
  applyDecisions(s, items, { 'g|checkin|cout': { ...defaultDecision(items[0]), selected: true } })
  assert.equal(JSON.stringify(s), before)
})

test('a fact marked internal in one file is internal in every file', () => {
  const items = buildReviewItems([
    file('A.pdf', [prop({ field: f(null, 'Pool gate', 'Code 1234') })]),
    file('B.pdf', [prop({ field: f(null, 'Pool gate', 'code 1234.'), audience: 'internal', internal_reason: 'Door code' })]),
  ], sections())
  assert.deepEqual(items.map((i) => [i.id, i.internal]), [['i|checkin|new:pool gate', true]])
  assert.equal(isBulkSelectable(items[0]), false)
})

test('a new row says nothing about yes/no columns the document leaves out', () => {
  const secs = sections()
  const items = buildReviewItems([file('A.pdf', [prop({ section_id: 'dining', row: { name: 'Harbor Grill', values: { hours: '5-10 PM' } } })])], secs)
  const { sections: next } = applyDecisions(secs, items, { [items[0].id]: { ...defaultDecision(items[0]), selected: true } })
  const text = renderSectionContent(next.find((s) => s.id === 'dining'))
  assert.match(text, /- Harbor Grill\n {2}Hours: 5-10 PM(\n- |\n*$)/)
})

test('a stated "no" fills a blank yes/no cell', () => {
  const secs = sections()
  secs[1].items[0].reservations = ''
  const [item] = buildReviewItems([file('A.pdf', [prop({ section_id: 'dining', row: { name: 'Rose Tavern', values: { reservations: false } } })])], secs)
  assert.equal(item.status, 'new')
})

test('contradictions retain the matching current source and cannot be accepted in bulk', () => {
  const s = sections()
  s[0].fields.push(field('petFee', 'Fee Structure', '$20 per pet, per night'))
  const [item] = buildReviewItems([file('Guide.pdf', [25,20].map((n,i) =>
    prop({ page: i ? 8 : 5, field: f('petFee','Fee Structure', '$' + n + ' per pet, per night') })))], s)
  assert.equal(documentConflict(item), true)
  assert.equal(defaultDecision(item).mode, 'keep')
  assert.equal(isBulkSelectable(item), false)
  assert.deepEqual(item.candidates.map(c => c.location), ['p. 5','p. 8'])
})

test('independent additions to one field preserve its text, labels and other selections', () => {
  const s = sections()
  s[0].fields.push(field('otherConveniences', 'Other Conveniences', 'ATM'))
  const items = buildReviewItems([file('Guide.pdf', [
    prop({ subject:'Quiet hours', field:f('otherConveniences','Other Conveniences','10 PM to 7 AM') }),
    prop({ subject:'Lost key card', field:f('otherConveniences','Other Conveniences','Free') }),
  ])], s)
  assert.equal(items.length, 2)
  const decisions = Object.fromEntries(items.map(i=>[i.id,{...defaultDecision(i),selected:true}]))
  const { sections: out } = applyDecisions(s,items,decisions)
  assert.equal(out[0].fields.at(-1).value,'ATM; Quiet hours: 10 PM to 7 AM; Lost key card: Free')
  assert.ok(buildReviewItems([file('Guide.pdf',[prop({subject:'Lost key card',field:f('otherConveniences','Other Conveniences','Free')})])],out)[0].status === 'same')
})

test('equivalent times consolidate citations, punctuation is blank, different units stay distinct', () => {
  const s = sections()
  s[0].fields.push(field('hours','Hours','.'),field('fee','Fee','$25 per stay'))
  const [hours,fee] = buildReviewItems([file('Guide.pdf',[
    prop({field:f('hours','Hours','8:00 AM – 10:00 PM')}),
    prop({field:f('hours','Hours','8 AM to 10 PM'),page:13,quote_verified:null}),
    prop({field:f('fee','Fee','$25 per night')}),
  ])],s)
  assert.equal(hours.status,'new')
  assert.equal(hours.current,'')
  assert.equal(hours.candidates[0].citations[0].location,'p. 13')
  assert.ok(needsVerification(hours))
  assert.equal(fee.status,'conflict')
})

test('a deposit already covered by another section is retained with its inspection condition', () => {
  const s=sections()
  s[0].fields.push(field('ccPolicy','Credit card policy','A damage deposit of $250 is collected on arrival, refunded within 7 days subject to property inspection.'))
  const [item]=buildReviewItems([file('Guide.pdf',[prop({section_id:'dining',field:f(null,'Damage deposit','$250 collected on arrival, refunded within 7 days')})])],s)
  assert.equal(item.status,'same')
  assert.equal(item.matchedLabel,'Credit card policy')
})

test('late checkout retains request instructions and citations but separates different conditions', () => {
  const s = sections()
  s[0].fields.push(field('lateCout', 'Late Check-Out Policy', '.'))
  const policy = 'Until 1:00 PM for $30, subject to availability.'
  const extract = (summary) => buildReviewItems([file('Guide.pdf', [
    prop({ page: 13, field: f('lateCout', 'Late Check-Out Policy', summary) }),
    prop({ page: 1, field: f('lateCout', 'Late Check-Out Policy', policy + ' Ask the front desk on the morning of departure.') }),
  ])], s)[0]
  const item = extract(policy + ' Request through the front desk')
  assert.equal(item.status, 'new')
  assert.equal(documentConflict(item), false)
  assert.match(item.candidates[0].value, /morning/)
  const decision = { ...defaultDecision(item), selected: true }
  const { sections: next } = applyDecisions(s, [item], { [item.id]: decision })
  assert.equal(next[0].fields.at(-1).sourceRef, 'Guide.pdf, p. 1; Guide.pdf, p. 13')
  assert.ok(documentConflict(extract(policy.replace('$30', '$35'))))
  assert.ok(documentConflict(extract(policy + ' Weekdays only.')))
})

test('matching wording variants and scope differences have distinct treatment', () => {
  const s = sections()
  s[0].fields.push(
    field('earlyCin', 'Early Check-In Policy', 'Early check-in may be available on request.'),
    field('selfPark', 'Self-Parking', 'Free on-site parking.'),
    field('petTypes', 'Types Allowed', 'Dogs and cats only welcome. Maximum of 2 pets allowed'),
    field('cards', 'Accepted Cards', 'Visa, Mastercard, and debit cards accepted. Cash is not accepted.'),
  )
  const [early, parking, pets, cards] = buildReviewItems([file('Guide.pdf', [
    prop({ field: f('earlyCin', 'Early Check-In Policy', 'May be available on request.') }),
    prop({ field: f('selfPark', 'Self-Parking', 'Free for registered guests.') }),
    prop({ field: f('petTypes', 'Types Allowed', 'Dogs and cats only. Maximum of 2 pets per room.') }),
    prop({ field: f('cards', 'Accepted Cards', 'Visa, Mastercard and debit cards. Cash is not accepted.') }),
  ])], s)
  assert.equal(early.status, 'same')
  assert.equal(cards.status, 'same')
  assert.ok(needsVerification(parking) && needsVerification(pets))
  assert.equal(defaultDecision(parking).mode, 'keep')
})

test('a conflicting new row cell has no implicit winner when another cell is edited', () => {
  const s = sections()
  const [item] = buildReviewItems([file('Guide.pdf', ['9 AM','11 AM'].map(hours =>
    prop({ section_id: 'dining', row: { name: 'Lobby Cafe', values: { hours, reservations: true } } })
  ))], s)
  const decision = { ...defaultDecision(item), selected: true }
  assert.ok(documentConflict(item))
  assert.equal(willChange(item, decision), false)
  decision.cells.hours = { mode: 'replace', pick: 1, value: '11 AM' }
  const { sections: out } = applyDecisions(s, [item], { [item.id]: decision })
  assert.equal(out[1].items.at(-1).hours, '11 AM')
})

test('preview groups the final merged text and edited values without changing the editor', () => {
  const s = sections()
  s[0].fields.push(field('otherConveniences', 'Other Conveniences', 'ATM'))
  const items = buildReviewItems([file('Guide.pdf', [
    prop({ field: f('cin', 'Check-In Time', '4 PM') }),
    prop({ field: f(null, 'Luggage', 'Free') }),
    prop({ subject: 'Lost key', field: f('otherConveniences', 'Other Conveniences', 'Free') }),
    prop({ subject: 'Quiet hours', field: f('otherConveniences', 'Other Conveniences', '10 PM to 7 AM') }),
    prop({ section_id: 'dining', field: f('roomService', 'Room Service', '24 hours', true) }),
  ])], s)
  const decisions = Object.fromEntries(items.map(i => [i.id, { ...defaultDecision(i), selected: true }]))
  decisions['g|checkin|new:luggage'].value = 'Free until 6 PM'
  const { sections: next } = applyDecisions(s, items, decisions)
  assert.deepEqual(previewChanges(s, next), [
    { id: 'checkin', title: 'Check-in', changes: [
      { label: 'Other Conveniences', before: 'ATM', after: 'ATM; Lost key: Free; Quiet hours: 10 PM to 7 AM' },
      { label: 'Luggage', before: '', after: 'Free until 6 PM' },
    ] },
    { id: 'dining', title: 'Dining', changes: [{ label: 'Room Service', before: '', after: '24 hours' }] },
  ])
  assert.equal(s[0].fields.at(-1).value, 'ATM')
  assert.deepEqual(previewChanges(s, s), [])
})

test('preview includes only changed cells and meaningful details of new cards', () => {
  const s = sections()
  const items = buildReviewItems([file('Guide.pdf', [
    prop({ section_id: 'dining', row: { name: 'Rose Tavern', values: { hours: '5-10 PM', reservations: true } } }),
    prop({ section_id: 'dining', row: { name: 'Cafe', values: { reservations: false } } }),
    prop({ section_id: 'pool', row: { name: 'Spa Pool', values: { hours: '8-9' } } }),
  ])], s)
  const decisions = Object.fromEntries(items.map(i => [i.id, { ...defaultDecision(i), selected: true }]))
  const { sections: next } = applyDecisions(s, items, decisions)
  const [dining, pool] = previewChanges(s, next)
  assert.deepEqual(dining.changes, [
    { label: 'Rose Tavern · Reservations', before: 'No', after: 'Yes' },
    { label: 'Cafe', before: '', after: 'Reservations · No' },
  ])
  assert.deepEqual(pool.changes, [{ label: 'Spa Pool', before: '', after: 'Hours · 8-9' }])
})

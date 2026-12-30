import test from 'node:test'
import assert from 'node:assert/strict'
import { inquiryEmailProblem, linkDeliveryProblem } from '../lib/provider-delivery.ts'

const link = (over = {}) => ({ channel: 'email', delivery_status: 'sent', ...over })
const inquiry = (over = {}) => ({ email_status: 'sent', sent_to: 'a@hotel.test', ...over })

test('no report, or a delivered one, changes nothing', () => {
  for (const provider_delivery_status of [undefined, null, 'delivered']) {
    assert.equal(linkDeliveryProblem(link({ provider_delivery_status })), null)
    assert.equal(inquiryEmailProblem(inquiry({ provider_delivery_status })), null)
  }
})

test('a refused or reported message is named as such', () => {
  assert.equal(linkDeliveryProblem(link({ provider_delivery_status: 'undelivered' })), 'bounced')
  assert.equal(linkDeliveryProblem(link({ channel: 'sms', provider_delivery_status: 'undelivered' })), 'not received')
  assert.equal(linkDeliveryProblem(link({ provider_delivery_status: 'complained' })), 'marked as spam')
  assert.equal(inquiryEmailProblem(inquiry({ provider_delivery_status: 'complained' })).label, 'Marked as spam')
  assert.equal(inquiryEmailProblem(inquiry({ provider_delivery_status: 'undelivered' })).label, 'Email bounced')
})

test('with several addresses it is not known which one refused', () => {
  const several = [{ sent_to: 'a@hotel.test, b@hotel.test' }, { sent_cc: 'c@hotel.test' }]
  for (const over of several) {
    assert.match(inquiryEmailProblem(inquiry({ provider_delivery_status: 'undelivered', ...over })).reason, /at least one address/)
  }
  assert.doesNotMatch(inquiryEmailProblem(inquiry({ provider_delivery_status: 'undelivered', sent_cc: null })).reason, /at least one/)
})

test('a report only counts for a message that was sent', () => {
  assert.equal(linkDeliveryProblem(link({ delivery_status: 'gave_up', provider_delivery_status: 'undelivered' })), null)
  assert.equal(inquiryEmailProblem(inquiry({ email_status: 'failed', provider_delivery_status: 'undelivered' })), null)
})

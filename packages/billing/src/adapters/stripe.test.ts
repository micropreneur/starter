import Stripe from 'stripe'
import { describe, expect, it } from 'vitest'

import { BillingWebhookVerificationError, getScheduledCancellation } from '../port'
import { createStripeBillingProvider } from './stripe'

const secret = 'whsec_contract_test'
const payload = JSON.stringify({
  api_version: '2026-07-29.basil',
  created: 1_785_628_800,
  data: {
    object: {
      cancel_at_period_end: false,
      customer: 'cus_contract',
      id: 'sub_contract',
      items: {
        data: [
          {
            current_period_end: 1_788_307_200,
            price: { id: 'price_monthly' },
          },
        ],
      },
      object: 'subscription',
      status: 'active',
    },
  },
  id: 'evt_contract',
  livemode: false,
  object: 'event',
  pending_webhooks: 1,
  request: null,
  type: 'customer.subscription.updated',
})

describe('Stripe billing adapter', () => {
  it('rejects invalid signatures and normalizes a verified subscription event', async () => {
    const provider = createStripeBillingProvider('sk_test_contract')

    await expect(provider.parseWebhook(payload, 'invalid', secret)).rejects.toBeInstanceOf(
      BillingWebhookVerificationError,
    )

    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret })
    await expect(provider.parseWebhook(payload, signature, secret)).resolves.toMatchObject({
      id: 'evt_contract',
      subscription: {
        customerId: 'cus_contract',
        id: 'sub_contract',
        priceId: 'price_monthly',
        status: 'active',
      },
      type: 'subscription.changed',
    })
  })

  it.each([
    ['no scheduled cancellation', false, null, false],
    ['a classic cancellation', true, 1_788_307_200, true],
    ['a flexible billing cancellation from the portal', false, 1_788_307_200, true],
    ['a cancellation date after this period', false, 1_790_985_600, false],
  ])('normalizes %s', async (_name, cancelAtPeriodEnd, cancelAt, expected) => {
    const provider = createStripeBillingProvider('sk_test_contract')
    const event = JSON.parse(payload)
    event.data.object.cancel_at_period_end = cancelAtPeriodEnd
    event.data.object.cancel_at = cancelAt
    const body = JSON.stringify(event)
    const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret })

    await expect(provider.parseWebhook(body, signature, secret)).resolves.toMatchObject({
      subscription: { cancelAtPeriodEnd: expected, status: 'active' },
    })
  })

  it('reports a scheduled cancellation only while the subscription is open', () => {
    const subscription = {
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date('2027-01-22T00:00:00Z'),
      priceId: 'price_monthly',
      status: 'active',
      userId: 'user_contract',
    } as const

    expect(getScheduledCancellation(subscription)).toEqual(subscription.currentPeriodEnd)
    expect(getScheduledCancellation({ ...subscription, cancelAtPeriodEnd: false })).toBeNull()
    expect(getScheduledCancellation({ ...subscription, status: 'canceled' })).toBeNull()
    expect(getScheduledCancellation(null)).toBeNull()
  })
})

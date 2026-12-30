import { describe, expect, it, vi } from 'vitest'

import { createLocalEmailAdapter, renderEmail, resolveEmailProvider } from './index'

describe('email adapters', () => {
  it('captures local delivery without network access', async () => {
    const report = vi.fn()
    const email = createLocalEmailAdapter(report)
    const delivery = await email.send({
      actionUrl: 'http://localhost:3000/reset?token=secret',
      name: 'Ada',
      template: 'reset_password',
      to: 'ada@example.com',
    })

    expect(delivery.id).toMatch(/^local_/)
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Reset your password' }))
  })

  it('escapes user-controlled template values', () => {
    const rendered = renderEmail({
      name: '<script>alert(1)',
      template: 'welcome',
      to: 'ada@example.com',
    })
    expect(rendered.html).not.toContain('<script>')
    expect(rendered.html).toContain('&lt;script&gt;')
  })

  it('asks the owner of an address before an account moves to it', () => {
    const { text } = renderEmail({
      actionUrl: 'http://localhost:3000/change',
      template: 'change_email',
      to: 'ada@example.com',
    })
    expect(text).toContain('asked to change its email address to this one')
    expect(text).toContain('If this was not you, ignore this email')
    expect(text).not.toMatch(/password/i)
  })

  it.each([
    'https://other.example/claim',
    'Ada, visit other.example now',
    'www.other.example',
    'other。example',
    '192.0.2.1',
    'ada@other.example',
    'A'.repeat(61),
    ' \n ',
  ])('leaves %j out of the greeting', (name) => {
    for (const template of ['reset_password', 'welcome'] as const) {
      const actionUrl = 'https://starter.example/link'
      const { html, text } = renderEmail({ actionUrl, name, template, to: 'ada@example.com' })
      expect(text).toMatch(/^Hi there, /)
      expect(html).toContain('Hi there, ')
    }
  })

  it.each(['Ada', 'J.R. Smith', "Anne-Marie O'Neil", '山田 太郎', 'José da Silva Jr.'])(
    'greets %s by name',
    (name) => {
      const { text } = renderEmail({ name, template: 'welcome', to: 'ada@example.com' })
      expect(text).toContain(`Hi ${name}, `)
    },
  )

  it('keeps the greeting on one line', () => {
    const { text } = renderEmail({
      name: 'Ada\n\nLovelace',
      template: 'welcome',
      to: 'a@b.example',
    })
    expect(text).toContain('Hi Ada Lovelace, ')
  })

  it('keeps local capture local and fails closed in production', () => {
    expect(resolveEmailProvider(undefined, true)).toBe('local')
    expect(() => resolveEmailProvider(undefined, false)).toThrow('EMAIL_PROVIDER')
    expect(() => resolveEmailProvider('local', false)).toThrow('disabled')
  })
})

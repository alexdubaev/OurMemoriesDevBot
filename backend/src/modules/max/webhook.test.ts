import { expect, test } from 'bun:test'

import { createMaxWebhook } from './transport/webhook'
import { giftCommand, ozonMinWords } from '../../bot-settings'
import { parseGiftShare } from './application/gift-share'
import { normalizeMaxUpdate } from './transport/update-mapping'

test('Ozon shares with a space before a single link work with and without a MAX preview', () => {
  for (const [title, url] of [
    ['Новогодний подарок сладкий для детей в садик и школу, мягкая игрушка 500 гр с конфетами Аленка, Рот Фронт, Бабаевский, Яшкино, Символ 2027, ДедМорозовик', 'https://ozon.ru/t/HMhuh0j'],
    ['Светящиеся игрушки для ванной Транспорт для детей от 1 лет, загораются при контакте с водой', 'https://ozon.ru/t/8LQ4fWw'],
  ] as const) {
    for (const attachments of [[], [{ type: 'share', payload: { url } }]]) {
      const event = normalizeMaxUpdate({ update_type: 'message_created', timestamp: 1757844000000, message: {
        sender: { user_id: 77 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 900 },
        body: { mid: 'gift', text: title + ' ' + url, attachments },
      } })
      if (event.kind !== 'message_created') throw new Error('Expected message')
      expect(event.attachments).toEqual([])
      expect(parseGiftShare(event.text, event.giftPreview)).toMatchObject({ url, title: title.slice(0, 120).trim() })
    }
  }
  expect(parseGiftShare(giftCommand + ' https://ozon.ru/t/abc')?.shop).toBe('Ozon')
  expect(parseGiftShare(giftCommand + ' https://shop.example/item')).toBeNull()
  expect(parseGiftShare('Товар '.repeat(ozonMinWords) + 'https://ozon.ru/t/abc')?.shop).toBe('Ozon')
  expect(parseGiftShare('Сегодня купили https://ozon.ru/t/abc')).toBeNull()
  expect(parseGiftShare('Игрушки для ванной https://ozon.ru/t/abc и ещё текст')).toBeNull()
})

const secret = 'test-only-webhook-secret'
const valid = JSON.stringify({ update_type: 'bot_started', timestamp: 1700000000000, chat_id: 1, user: { user_id: 2 }, payload: null })

function route(acceptUpdate: (event: unknown) => Promise<unknown>, bodyLimitBytes = 512) {
  return createMaxWebhook({ secret, bodyLimitBytes, acceptUpdate })
}

test('checks secret before parsing malformed JSON and bounds declared/actual UTF-8 bytes', async () => {
  let accepts = 0
  const app = route(async () => { accepts += 1 })
  expect((await app.request('/webhooks/max', { method: 'POST', headers: { 'X-Max-Bot-Api-Secret': 'wrong' }, body: '{' })).status).toBe(401)
  expect((await app.request('/webhooks/max', { method: 'POST', headers: { 'X-Max-Bot-Api-Secret': secret, 'Content-Length': '999' }, body: valid })).status).toBe(413)
  expect((await app.request('/webhooks/max', { method: 'POST', headers: { 'X-Max-Bot-Api-Secret': secret }, body: '🙂'.repeat(200) })).status).toBe(413)
  expect(accepts).toBe(0)
})

test('returns 400 for malformed JSON/supported events and 200 ignored for unsupported events', async () => {
  let accepts = 0
  const app = route(async () => { accepts += 1 })
  const headers = { 'X-Max-Bot-Api-Secret': secret, 'Content-Type': 'application/json' }
  expect((await app.request('/webhooks/max', { method: 'POST', headers, body: '{' })).status).toBe(400)
  expect((await app.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify({ update_type: 'bot_started', timestamp: 1, chat_id: 1 }) })).status).toBe(400)
  expect((await app.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify({ update_type: 'other', token: 'raw' }) })).status).toBe(200)
  expect(accepts).toBe(0)
})

test('accepts valid events before acknowledging and returns retryable failure when acceptance fails', async () => {
  let release: (() => void) | undefined
  let accepted = false
  const pending = new Promise<void>((resolve) => { release = resolve })
  const app = route(async () => { await pending; accepted = true })
  const request = app.request('/webhooks/max', { method: 'POST', headers: { 'X-Max-Bot-Api-Secret': secret }, body: valid })
  await Promise.resolve()
  expect(accepted).toBe(false)
  release!()
  expect((await request).status).toBe(200)
  const failed = route(async () => { throw new Error('test failure') })
  expect((await failed.request('/webhooks/max', { method: 'POST', headers: { 'X-Max-Bot-Api-Secret': secret }, body: valid })).status).toBe(503)
})

test('forwards the exact raw lifecycle update to acceptance instead of acknowledging it as unknown', async () => {
  const rawBody = '{"update_type":"bot_added","timestamp":1700000000000,"chat_id":9223372036854775807,"is_channel":true,"user":{"user_id":42}}'
  let accepted: unknown
  const app = route(async (event) => { accepted = event })
  const response = await app.request('/webhooks/max', {
    method: 'POST',
    headers: { 'X-Max-Bot-Api-Secret': secret, 'Content-Type': 'application/json' },
    body: rawBody,
  })
  expect(response.status).toBe(200)
  expect(accepted).toEqual({ kind: 'bot_added', rawPayload: rawBody })
})

test('preserves the stopped recipient int64 and rejects ambiguous stop identities', async () => {
  let accepted: unknown
  const app = route(async (event) => { accepted = event })
  const headers = { 'X-Max-Bot-Api-Secret': secret, 'Content-Type': 'application/json' }
  const body = '{"update_type":"bot_stopped","timestamp":1700000000000,"chat_id":9223372036854775807,"user":{"user_id":9223372036854775807}}'
  expect((await app.request('/webhooks/max', { method: 'POST', headers, body })).status).toBe(200)
  expect(accepted).toEqual({ kind: 'bot_stopped', chatId: '9223372036854775807', userId: '9223372036854775807', occurredAt: '2023-11-14T22:13:20.000Z', payload: null })
  const ambiguous = body.replace('"user_id":9223372036854775807', '"user_id":1,"user_id":2')
  expect((await app.request('/webhooks/max', { method: 'POST', headers, body: ambiguous })).status).toBe(400)
})

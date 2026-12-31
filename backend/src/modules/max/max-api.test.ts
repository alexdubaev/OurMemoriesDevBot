import { describe, expect, test } from 'bun:test'

import { createMaxApi, MaxProviderError } from './infrastructure/max-api'

const token = 'max:test-only-token'

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('MAX API client', () => {
  test('Ozon delayed preview requires the original dialog, message and product', async () => {
    const input = { messageId: 'mid.1', senderId: '11', recipientId: '22', url: 'https://ozon.ru/t/loVvUT4' }
    const image = 'https://i.oneme.ru/test'
    const share = { type: 'share', payload: { url: input.url }, image_url: image }
    const message = { sender: { user_id: 11 }, recipient: { user_id: 22, chat_type: 'dialog' },
      body: { mid: input.messageId, attachments: [share] } }
    const api = createMaxApi(token, { fetch: async () => response({ messages: [message] }) })
    expect(await api.getGiftPreview!(input)).toBe(image)
    for (const field of ['messageId', 'senderId', 'recipientId', 'url']) {
      expect(await api.getGiftPreview!({ ...input, [field]: 'other' })).toBeNull()
    }
    message.recipient.chat_type = 'channel'
    expect(await api.getGiftPreview!(input)).toBeNull()
  })

  test('uses the pinned host and header-only token for identity', async () => {
    const requests: Request[] = []
    const api = createMaxApi(token, {
      fetch: async (input, init) => {
        requests.push(new Request(input, init))
        return response({ user_id: 42, username: 'OurMemoriesMaxBot', is_bot: true, name: 'optional' })
      },
    })

    await expect(api.getMe()).resolves.toEqual({
      userId: 42,
      username: 'OurMemoriesMaxBot',
      isBot: true,
    })
    expect(requests[0]!.url).toBe('https://platform-api2.max.ru/me')
    expect(requests[0]!.headers.get('authorization')).toBe(token)
    expect(requests[0]!.url).not.toContain(token)
  })

  test('normalizes subscriptions and sends the exact create body', async () => {
    const requests: Request[] = []
    const api = createMaxApi(token, {
      fetch: async (input, init) => {
        requests.push(new Request(input, init))
        return requests.length === 1
          ? response({ subscriptions: [{ url: 'https://example.com/hook', time: 1700000000000, update_types: ['message_created'] }] })
          : response({ success: true })
      },
    })

    await expect(api.getSubscriptions()).resolves.toEqual([{
      url: 'https://example.com/hook', time: 1700000000000, updateTypes: ['message_created'],
    }])
    await expect(api.createSubscription({
      url: 'https://example.com/hook', updateTypes: [
        'message_callback', 'bot_started', 'message_created', 'bot_added', 'bot_removed', 'bot_admin_permissions_changed',
      ], secret: 'test-only-secret',
    })).resolves.toEqual({ success: true })
    expect(requests[0]!.url).toBe('https://platform-api2.max.ru/subscriptions')
    expect(requests[1]!.method).toBe('POST')
    const requestBody = await requests[1]!.json()
    expect(requestBody).toEqual({
      url: 'https://example.com/hook', update_types: [
        'message_callback', 'bot_started', 'message_created', 'bot_added', 'bot_removed', 'bot_admin_permissions_changed',
      ], secret: 'test-only-secret',
    })
    expect(JSON.stringify(requestBody)).not.toContain('version')
  })

  test('encodes only the delete URL query parameter and never the token', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, {
      fetch: async (input, init) => {
        request = new Request(input, init)
        return response({ success: true })
      },
    })

    await expect(api.deleteSubscription('https://example.com/a?x=1&y=2')).resolves.toEqual({ success: true })
    expect(request!.url).toBe('https://platform-api2.max.ru/subscriptions?url=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1%26y%3D2')
    expect(request!.headers.get('authorization')).toBe(token)
    expect(request!.url).not.toContain(token)
  })

  test('rejects subscription secrets outside the documented character and length bounds before fetch', async () => {
    let fetchCalls = 0
    const api = createMaxApi(token, { fetch: async () => {
      fetchCalls += 1
      return response({ success: true })
    } })
    const input = { url: 'https://example.com/hook', updateTypes: ['message_created'], secret: '' }
    await expect(api.createSubscription({ ...input, secret: 'abcd' })).rejects.toBeInstanceOf(MaxProviderError)
    await expect(api.createSubscription({ ...input, secret: 'a'.repeat(257) })).rejects.toBeInstanceOf(MaxProviderError)
    await expect(api.createSubscription({ ...input, secret: 'abc$d' })).rejects.toBeInstanceOf(MaxProviderError)
    expect(fetchCalls).toBe(0)
  })

  test('sends a narrow message request with only the recipient in the query and token in the header', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, {
      fetch: async (input, init) => {
        request = new Request(input, init)
        return response({ message: { body: 'accepted' } })
      },
    })

    await expect(api.sendMessage({ userId: '77', text: 'Сохраняем…' })).resolves.toBeUndefined()
    expect(request!.method).toBe('POST')
    expect(request!.url).toBe('https://platform-api2.max.ru/messages?user_id=77')
    expect(request!.headers.get('content-type')).toBe('application/json')
    expect(request!.headers.get('authorization')).toBe(token)
    expect(await request!.json()).toEqual({ text: 'Сохраняем…' })
    expect(request!.url).not.toContain(token)
  })

  test('validates decimal recipients, the 4000-code-point bound, and the documented response envelope', async () => {
    let fetchCalls = 0
    const api = createMaxApi(token, {
      fetch: async () => {
        fetchCalls += 1
        return response({ message: {} })
      },
    })

    for (const userId of ['', '0', '-1', '1.2', 'abc']) {
      await expect(api.sendMessage({ userId, text: 'ok' })).rejects.toBeInstanceOf(MaxProviderError)
    }
    await expect(api.sendMessage({ userId: '77', text: '💛'.repeat(4_001) })).rejects.toBeInstanceOf(MaxProviderError)
    await expect(api.sendMessage({ userId: '77', text: 'ok' })).resolves.toBeUndefined()
    await expect(createMaxApi(token, { fetch: async () => response({}) }).sendMessage({ userId: '77', text: 'ok' }))
      .rejects.toBeInstanceOf(MaxProviderError)
    expect(fetchCalls).toBe(1)
  })

  test('exposes only a sanitized numeric retry delay for a rate limit', async () => {
    const api = createMaxApi(token, {
      fetch: async () => new Response(JSON.stringify({ message: token }), {
        status: 429,
        headers: { 'retry-after': '17.5', 'content-type': 'application/json' },
      }),
    })

    await expect(api.sendMessage({ userId: '77', text: 'ok' })).rejects.toMatchObject({
      name: 'MaxProviderError', retryAfterSeconds: 17.5,
    })
    await expect(api.sendMessage({ userId: '77', text: 'ok' })).rejects.not.toThrow(token)
  })

  test('rejects non-2xx, malformed responses, and network failures generically', async () => {
    const statuses = [
      async () => response({ message: token }, 500),
      async () => response({ user_id: 0, username: '', is_bot: true }),
      async () => { throw new Error(`network ${token}`) },
    ]
    for (const fetch of statuses) {
      const api = createMaxApi(token, { fetch })
      await expect(api.getMe()).rejects.toBeInstanceOf(MaxProviderError)
      await expect(api.getMe()).rejects.not.toThrow(token)
    }
  })

  test('distinguishes malformed video responses from retryable provider failures', async () => {
    const malformed = createMaxApi(token, { fetch: async () => response({ urls: { mp4_720: 'http://unsafe.example/video.mp4' } }) })
    await expect(malformed.getVideo!('rotating/token')).rejects.toMatchObject({ name: 'MaxProviderError', retryable: false })

    const unavailable = createMaxApi(token, { fetch: async () => { throw new Error('network unavailable') } })
    await expect(unavailable.getVideo!('rotating/token')).rejects.toMatchObject({ name: 'MaxProviderError', retryable: true })
  })

  test('combines the fixed timeout with caller cancellation', async () => {
    const api = createMaxApi(token, {
      fetch: (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')), { once: true })
      }),
    })
    await expect(api.getMe()).rejects.toBeInstanceOf(MaxProviderError)

    const controller = new AbortController()
    const pending = api.getMe(controller.signal)
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(MaxProviderError)
  }, 12_000)

  test('looks up a message with only its encoded identity and returns ordered transient URLs', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, { fetch: async (input, init) => {
      request = new Request(input, init)
      return response({ messages: [{ sender: { user_id: 42 }, recipient: { chat_id: null, chat_type: 'dialog', user_id: 99 }, body: {
        mid: 'm/1', attachments: [
          { type: 'image', payload: { photo_id: 1_234, token: 'rotating', url: 'https://i.oneme.ru/a' } },
          { type: 'file', payload: { fileId: 'f-1', token: 'rotating-2', url: 'https://fd.oneme.ru/b' }, filename: 'x.png', size: 12 },
        ],
      } }] })
    } })
    await expect(api.getMessage('m/1')).resolves.toEqual({ messageId: 'm/1', senderId: '42', recipientId: '99', recipientType: 'dialog', text: null, attachments: [
      { kind: 'image', providerAttachmentId: '1234', url: 'https://i.oneme.ru/a' },
      { kind: 'file', providerAttachmentId: 'f-1', filename: 'x.png', declaredSize: 12, url: 'https://fd.oneme.ru/b' },
    ] })
    expect(request!.method).toBe('GET')
    expect(request!.url).toBe('https://platform-api2.max.ru/messages?message_ids=m%2F1')
    expect(request!.headers.get('authorization')).toBe(token)
    expect(JSON.stringify(request)).not.toContain('rotating')
  })

  test('accepts a live-shaped direct dialog with a positive numeric chat id', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [{
      sender: { user_id: 42 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 99 }, body: {
        mid: 'live-m/1', attachments: [],
      },
    }] }) })

    await expect(api.getMessage('live-m/1')).resolves.toEqual({
      messageId: 'live-m/1', senderId: '42', recipientId: '99', recipientType: 'dialog', text: null, attachments: [],
    })
  })

  test('resolves supported media from the direct forwarded envelope without requiring a video URL', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [{
      sender: { user_id: 42 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 99 }, timestamp: 1_790_000_000_000,
      body: { mid: 'outer-forward', attachments: [] },
      link: { type: 'forward', message: { mid: 'private-original', timestamp: 1_789_000_000_000,
        attachments: [{ type: 'video', payload: { token: 'provider-confirmed-token', duration: 4 } }] } },
    }] }) })

    await expect(api.getMessage('outer-forward')).resolves.toMatchObject({
      messageId: 'outer-forward', senderId: '42', recipientId: '99', recipientType: 'dialog',
      forwardedFrom: { messageId: 'private-original', timestamp: 1_789_000_000_000 },
      attachments: [], forwardedAttachments: [{ kind: 'video', providerAttachmentId: 'token-only-video', currentToken: 'provider-confirmed-token' }],
    })
  })
  test('keeps linked caption text separate from outer message text in direct and wrapped forward responses', async () => {
    const payload = { message: {
      sender: { user_id: 42 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 99 },
      body: { mid: 'outer-caption-forward', text: 'Outer comment must never become the caption', attachments: [] },
      link: { type: 'forward', message: { mid: 'private-caption-original', text: '  Original caption\n💛  ',
        attachments: [{ type: 'video', payload: { id: 456, token: 'provider-confirmed-token' } }] } },
    } }
    const bodyLinkCompatibility = { message: {
      sender: payload.message.sender, recipient: payload.message.recipient,
      body: { ...payload.message.body, link: payload.message.link },
    } }
    for (const wrap of [(value: typeof payload) => value, (value: typeof payload) => ({ messages: [value.message] }),
      () => bodyLinkCompatibility]) {
      const api = createMaxApi(token, { fetch: async () => response(wrap(payload)) })
      await expect(api.getMessage('outer-caption-forward')).resolves.toMatchObject({
        text: 'Outer comment must never become the caption',
        forwardedFrom: { messageId: 'private-caption-original' },
        forwardedText: '  Original caption\n💛  ',
        forwardedAttachments: [{ kind: 'video', providerAttachmentId: '456' }],
      })
    }
  })

  test('rejects a malformed linked caption safely', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [{
      sender: { user_id: 42 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 99 },
      body: { mid: 'outer-malformed-caption', text: 'Outer text is untrusted' },
      link: { type: 'forward', message: { mid: 'private-malformed-caption', text: { unsafe: true },
        attachments: [{ type: 'video', payload: { id: 456, token: 'provider-confirmed-token' } }] } },
    }] }) })
    await expect(api.getMessage('outer-malformed-caption')).rejects.toBeInstanceOf(MaxProviderError)
  })

  test('returns a text-only channel original when attachments are omitted and preserves its timestamp', async () => {
    const timestamp = 1_702_000_000_123
    const raw = `{"messages":[{"recipient":{"chat_id":-9007199254740993,"chat_type":"channel","user_id":null},"timestamp":${timestamp},"body":{"mid":"text-only-original","text":"Original channel text"}}]}`
    const api = createMaxApi(token, { fetch: async () => new Response(raw, { headers: { 'content-type': 'application/json' } }) })
    await expect(api.getMessage('text-only-original')).resolves.toEqual({
      messageId: 'text-only-original', senderId: '0', recipientId: '-9007199254740993', recipientType: 'channel',
      text: 'Original channel text', timestamp, attachments: [],
    })
  })

  test('rejects a looked-up original with an invalid timestamp, ambiguous mid, or malformed attachments', async () => {
    const malformed = [
      `{"message":{"recipient":{"chat_id":-90,"chat_type":"channel"},"timestamp":"1700000000000","body":{"mid":"requested-original","text":"x"}}}`,
      `{"message":{"recipient":{"chat_id":-90,"chat_type":"channel"},"body":{"mid":"other-original","text":"x"}}}`,
      `{"message":{"recipient":{"chat_id":-90,"chat_type":"channel"},"body":{"mid":"requested-original","attachments":{}}}}`,
      `{"message":{"recipient":{"chat_id":-90,"chat_type":"group"},"body":{"mid":"requested-original","text":"x"}}}`,
    ]
    for (const raw of malformed) {
      const api = createMaxApi(token, { fetch: async () => new Response(raw, { headers: { 'content-type': 'application/json' } }) })
      await expect(api.getMessage('requested-original')).rejects.toBeInstanceOf(MaxProviderError)
    }
  })

  test('resolves channel messages by the exact signed chat id when the provider omits the sender', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [{ recipient: {
      chat_id: -79560265048692, chat_type: 'channel', user_id: null,
    }, body: { mid: 'channel-message', attachments: [] } }] }) })
    await expect(api.getMessage('channel-message')).resolves.toEqual({
      messageId: 'channel-message', senderId: '0', recipientId: '-79560265048692', recipientType: 'channel', text: null, attachments: [],
    })
  })

  test('preserves an unsafe signed channel id from raw provider JSON for the expected message', async () => {
    const raw = '{"messages":[{"recipient":{"chat_id":9007199254740993,"chat_type":"channel","user_id":null},"body":{"mid":"requested-mid","attachments":[]}},{"recipient":{"chat_id":77,"chat_type":"channel"},"body":{"mid":"other-mid","attachments":[]}}]}'
    const api = createMaxApi(token, { fetch: async () => new Response(raw, { headers: { 'content-type': 'application/json' } }) })
    await expect(api.getMessage('requested-mid')).resolves.toEqual({
      messageId: 'requested-mid', senderId: '0', recipientId: '9007199254740993', recipientType: 'channel', text: null, attachments: [],
    })
  })

  test('preserves signed int64 boundaries and the documented decimal-string provider form', async () => {
    for (const chatId of ['9223372036854775807', '-9223372036854775808', '9007199254740993']) {
      const raw = `{"message":{"recipient":{"chat_id":${chatId},"chat_type":"channel"},"body":{"mid":"boundary-${chatId}","attachments":[]}}}`
      const api = createMaxApi(token, { fetch: async () => new Response(raw, { headers: { 'content-type': 'application/json' } }) })
      await expect(api.getMessage(`boundary-${chatId}`)).resolves.toMatchObject({ recipientId: chatId })
    }
    const rawString = '{"message":{"recipient":{"chat_id":"9007199254740993","chat_type":"channel"},"body":{"mid":"string-id","attachments":[]}}}'
    const stringApi = createMaxApi(token, { fetch: async () => new Response(rawString, { headers: { 'content-type': 'application/json' } }) })
    await expect(stringApi.getMessage('string-id')).resolves.toMatchObject({ recipientId: '9007199254740993' })
  })

  test('rejects ambiguous and out-of-range raw provider channel ids', async () => {
    for (const raw of [
      '{"messages":[{"recipient":{"chat_id":9223372036854775808,"chat_type":"channel"},"body":{"mid":"raw-bound","attachments":[]}}]}',
      '{"messages":[{"recipient":{"chat_id":-9223372036854775809,"chat_type":"channel"},"body":{"mid":"raw-bound-low","attachments":[]}}]}',
      '{"messages":[{"recipient":{"chat_id":1e3,"chat_type":"channel"},"body":{"mid":"raw-exponent","attachments":[]}}]}',
      '{"messages":[{"recipient":{"chat_id":1,"chat_id":2,"chat_type":"channel"},"body":{"mid":"raw-duplicate","attachments":[]}}]}',
    ]) {
      const api = createMaxApi(token, { fetch: async () => new Response(raw, { headers: { 'content-type': 'application/json' } }) })
      const mid = raw.includes('raw-bound-low') ? 'raw-bound-low' : raw.includes('raw-exponent') ? 'raw-exponent' :
        raw.includes('raw-bound') ? 'raw-bound' : 'raw-duplicate'
      await expect(api.getMessage(mid)).rejects.toBeInstanceOf(MaxProviderError)
    }
  })

  test('rejects truly unknown subscription update types before calling the provider', async () => {
    let fetchCalls = 0
    const api = createMaxApi(token, { fetch: async () => { fetchCalls++; return response({ success: true }) } })
    await expect(api.createSubscription({
      url: 'https://example.com/hook', updateTypes: ['message_created', 'future_unknown_type'], secret: 'test-only-secret',
    })).rejects.toBeInstanceOf(MaxProviderError)
    expect(fetchCalls).toBe(0)
  })

  test('re-fetches the confirmed audio shape and returns only its transient source URL', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [{
      sender: { user_id: 42 }, recipient: { chat_id: null, chat_type: 'dialog', user_id: 99 }, body: {
        mid: 'audio/1', attachments: [{ type: 'audio', payload: { id: 987, token: 'rotating-audio-token', url: 'https://i.oneme.ru/audio-987' } }],
      },
    }] }) })
    await expect(api.getMessage('audio/1')).resolves.toEqual({
      messageId: 'audio/1', senderId: '42', recipientId: '99', recipientType: 'dialog', text: null, attachments: [{
        kind: 'voice', providerAttachmentId: '987', url: 'https://i.oneme.ru/audio-987',
      }],
    })
  })

  test('accepts an opaque provider id for resolved native audio', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [{
      sender: { user_id: 42 }, recipient: { chat_id: null, chat_type: 'dialog', user_id: 99 }, body: {
        mid: 'audio/opaque', attachments: [{ type: 'audio', payload: { id: 'opaque-audio-id', token: 'rotating-audio-token', url: 'https://i.oneme.ru/audio-opaque' } }],
      },
    }] }) })
    await expect(api.getMessage('audio/opaque')).resolves.toMatchObject({ attachments: [{
      kind: 'voice', providerAttachmentId: 'opaque-audio-id', url: 'https://i.oneme.ru/audio-opaque',
    }] })
  })

  test('marks an empty message lookup as a safe missing-message result for native audio fallback', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ messages: [] }) })
    await expect(api.getMessage('audio/empty')).rejects.toMatchObject({ name: 'MaxProviderError', code: 'message_not_found', status: 404, retryable: false })
  })

  test('creates a video upload capability with a normalized HTTPS URL and opaque token', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, {
      fetch: async (input, init) => {
        request = new Request(input, init)
        return response({ url: 'https://upload.max.example/video', token: 'upload-token-1' })
      },
    })

    await expect(api.createVideoUpload!()).resolves.toEqual({
      url: 'https://upload.max.example/video', token: 'upload-token-1',
    })
    expect(request!.method).toBe('POST')
    expect(request!.url).toBe('https://platform-api2.max.ru/uploads?type=video')
    expect(request!.headers.get('authorization')).toBe(token)
    expect(request!.url).not.toContain(token)
  })

  test('MAX question sends a public postcard with both actions and preserves it on callback', async () => {
    const requests: Request[] = []
    const api = createMaxApi(token, { fetch: async (input, init) => {
      requests.push(new Request(input, init))
      return requests.length === 1 ? response({ message: {} }) : response({ success: true })
    } })
    const buttons = [{ text: 'Ответить', payload: 'mq:reply:turn' }, { text: 'Другой вопрос', payload: 'mq:next:turn' }]
    const card = { userId: '77', text: 'Миша', buttons }
    await expect(api.sendMessage({ ...card, questionCard: '../other' })).rejects.toBeInstanceOf(MaxProviderError)
    await api.sendMessage({ ...card, questionCard: 'nickname' })
    await api.notifyCallback!('q-1', 'Жду ваш ответ')
    expect(requests).toHaveLength(2)
    expect(requests[0]!.url).toBe('https://platform-api2.max.ru/messages?user_id=77')
    expect(await requests[0]!.json()).toEqual({ text: card.text, attachments: [
      { type: 'image', payload: { url: 'https://app.memoly.ru/assets/questions/nickname.jpg' } },
      { type: 'inline_keyboard', payload: { buttons: buttons.map(b => [{ ...b, type: 'callback' }]) } },
    ] })
    expect(requests[1]!.url).toBe('https://platform-api2.max.ru/answers?callback_id=q-1')
    expect(await requests[1]!.json()).toEqual({ notification: 'Жду ваш ответ' })
  })

  test('sends a source-bound choice keyboard and acknowledges its callback', async () => {
    const requests: Request[] = []
    const api = createMaxApi(token, { fetch: async (input, init) => {
      requests.push(new Request(input, init))
      return requests.length === 1 ? response({ message: {} }) : response({ success: true })
    } })
    await api.sendMessage({ userId: '77', text: 'Выберите семью', buttons: [
      { text: 'Семья A', payload: 'family:source-a:0' }, { text: 'Семья B', payload: 'family:source-a:1' },
    ] })
    await api.answerCallback?.('callback-1', 'Выбрано')
    expect(await requests[0]!.json()).toEqual({ text: 'Выберите семью', attachments: [{ type: 'inline_keyboard', payload: {
      buttons: [[{ type: 'callback', text: 'Семья A', payload: 'family:source-a:0' }],
        [{ type: 'callback', text: 'Семья B', payload: 'family:source-a:1' }]],
    } }] })
    expect(requests[1]!.url).toBe('https://platform-api2.max.ru/answers?callback_id=callback-1')
    expect(await requests[1]!.json()).toEqual({ message: { text: 'Выбрано', attachments: [] } })
  })

  test('sends a typed MAX open_app button with the unchanged invite start payload', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, { fetch: async (input, init) => {
      request = new Request(input, init)
      return response({ message: {} })
    } })
    const rawToken = 'a'.repeat(64)
    await api.sendMessage({ userId: '77', text: 'Вас приглашают в семью «Тёплый дом».', buttons: [
      { type: 'open_app', text: 'Открыть приглашение', webApp: 'OurMemoriesMaxBot', payload: `invite_${rawToken}` },
    ] })
    expect(await request!.json()).toEqual({ text: 'Вас приглашают в семью «Тёплый дом».', attachments: [{ type: 'inline_keyboard', payload: {
      buttons: [[{ type: 'open_app', text: 'Открыть приглашение', web_app: 'OurMemoriesMaxBot', payload: `invite_${rawToken}` }]],
    } }] })
  })

  test('rejects MAX keyboards that exceed thirty rows', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ message: {} }) })
    await expect(api.sendMessage({ userId: '77', text: 'Выберите семью', buttons: Array.from({ length: 31 }, (_, index) => ({
      text: `Семья ${index}`, payload: `family:source-a:${index}`,
    })) })).rejects.toThrow()
  })
  test('sends a bot-authenticated video attachment message and returns its provider identity', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, {
      fetch: async (input, init) => {
        request = new Request(input, init)
        return response({ message: { mid: 'outbound-message-1' } })
      },
    })

    await expect(api.sendVideoMessage!({ userId: '77', text: 'Видео', uploadToken: 'upload-token-1' }))
      .resolves.toEqual({ messageId: 'outbound-message-1' })
    expect(request!.method).toBe('POST')
    expect(request!.url).toBe('https://platform-api2.max.ru/messages?user_id=77')
    expect(request!.headers.get('authorization')).toBe(token)
    expect(await request!.json()).toEqual({
      text: 'Видео', attachments: [{ type: 'video', payload: { token: 'upload-token-1' } }],
    })
  })

  test('uploads one private image through the pinned MAX image host and reads its nested token', async () => {
    const requests: Request[] = []
    const api = createMaxApi(token, { fetch: async (input, init) => {
      requests.push(new Request(input, init))
      expect(init?.redirect).toBe('manual')
      return requests.length === 1
        ? response({ url: 'https://iu.oneme.ru/uploadImage?apiToken=opaque' })
        : response({ photos: { 'photo-1': { token: 'image-token-1' } } })
    } })
    const bytes = Uint8Array.of(0xff, 0xd8, 0xff)

    await expect(api.uploadImage!({ bytes, contentType: 'image/jpeg', fileName: 'backup.jpg' }))
      .resolves.toEqual({ token: 'image-token-1' })
    expect(requests.map((request) => [request.method, request.url])).toEqual([
      ['POST', 'https://platform-api2.max.ru/uploads?type=image'],
      ['POST', 'https://iu.oneme.ru/uploadImage?apiToken=opaque'],
    ])
    expect(requests[0]!.headers.get('authorization')).toBe(token)
    expect(requests[1]!.headers.get('authorization')).toBe(token)
    const form = await requests[1]!.formData()
    const file = form.get('data') as File
    expect(file.name).toBe('backup.jpg')
    expect(file.type).toBe('image/jpeg')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
  })

  test('rejects unsafe image upload URLs, redirects, malformed tokens, and oversized input', async () => {
    for (const url of ['http://iu.oneme.ru/uploadImage', 'https://evil.example/uploadImage',
      'https://iu.oneme.ru.evil.example/uploadImage', 'https://user:pass@iu.oneme.ru/uploadImage',
      'https://iu.oneme.ru:444/uploadImage']) {
      const api = createMaxApi(token, { fetch: async () => response({ url }) })
      await expect(api.uploadImage!({ bytes: Uint8Array.of(1), contentType: 'image/jpeg', fileName: 'backup.jpg' }))
        .rejects.toMatchObject({ name: 'MaxProviderError', retryable: false })
    }
    const redirected = createMaxApi(token, { fetch: async (_input, init) => {
      expect(init?.redirect).toBe('manual')
      return new Response(null, { status: 302, headers: { location: 'https://evil.example' } })
    } })
    await expect(redirected.uploadImage!({ bytes: Uint8Array.of(1), contentType: 'image/jpeg', fileName: 'backup.jpg' }))
      .rejects.toMatchObject({ name: 'MaxProviderError', retryable: false })
    let calls = 0
    const malformed = createMaxApi(token, { fetch: async () => ++calls % 2
      ? response({ url: 'https://iu.oneme.ru/uploadImage?apiToken=opaque' })
      : response({ photos: { a: { token: 'one' }, b: { token: 'two' } } }) })
    await expect(malformed.uploadImage!({ bytes: Uint8Array.of(1), contentType: 'image/jpeg', fileName: 'backup.jpg' }))
      .rejects.toBeInstanceOf(MaxProviderError)
    const missingToken = createMaxApi(token, { fetch: async () => ++calls % 2
      ? response({ url: 'https://iu.oneme.ru/uploadImage?apiToken=opaque' })
      : response({ photos: { 'photo-1': { token: '' } } }) })
    await expect(missingToken.uploadImage!({ bytes: Uint8Array.of(1), contentType: 'image/jpeg', fileName: 'backup.jpg' }))
      .rejects.toBeInstanceOf(MaxProviderError)
    const oversized = createMaxApi(token, { fetch: async () => { throw new Error('unexpected fetch') } })
    await expect(oversized.uploadImage!({ bytes: new Uint8Array(20_000_001), contentType: 'image/jpeg', fileName: 'backup.jpg' }))
      .rejects.toBeInstanceOf(MaxProviderError)
  })

  test('sends 1, 5, and 10 ordered image tokens as one channel post with a durable id', async () => {
    for (const count of [1, 5, 10]) {
      const requests: Request[] = []
      const api = createMaxApi(token, { fetch: async (input, init) => {
        requests.push(new Request(input, init))
        return response({ message: { body: { mid: `album-${count}` } } })
      } })
      const attachments = Array.from({ length: count }, (_, index) => ({ kind: 'image' as const, token: `image-${index}` }))
      await expect(api.sendMediaMessage!({ chatId: '12345', text: '', attachments }))
        .resolves.toEqual({ messageId: `album-${count}` })
      expect(requests).toHaveLength(1)
      expect(requests[0]!.url).toBe('https://platform-api2.max.ru/messages?chat_id=12345')
      expect(await requests[0]!.json()).toEqual({ text: '', attachments: attachments.map((item) => ({
        type: 'image', payload: { token: item.token },
      })) })
    }
  })

  test('preserves a negative signed channel ID exactly in the send request', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, { fetch: async (input, init) => {
      request = new Request(input, init)
      return response({ message: { mid: 'negative-channel-message' } })
    } })
    await expect(api.sendMediaMessage!({ chatId: '-88001', text: '', attachments: [{ kind: 'image', token: 'photo' }] }))
      .resolves.toEqual({ messageId: 'negative-channel-message' })
    expect(request!.url).toBe('https://platform-api2.max.ru/messages?chat_id=-88001')
  })

  test('preserves mixed attachment order and validates channel and token bounds', async () => {
    let request: Request | undefined
    const api = createMaxApi(token, { fetch: async (input, init) => {
      request = new Request(input, init)
      return response({ message: { mid: 'mixed-1' } })
    } })
    await expect(api.sendMediaMessage!({ chatId: '900', text: 'Caption', attachments: [
      { kind: 'image', token: 'p1' }, { kind: 'video', token: 'v2' },
      { kind: 'image', token: 'p3' }, { kind: 'video', token: 'v4' },
    ] })).resolves.toEqual({ messageId: 'mixed-1' })
    expect(await request!.json()).toEqual({ text: 'Caption', attachments: [
      { type: 'image', payload: { token: 'p1' } }, { type: 'video', payload: { token: 'v2' } },
      { type: 'image', payload: { token: 'p3' } }, { type: 'video', payload: { token: 'v4' } },
    ] })
    for (const chatId of ['', '0', '-0', 'abc', '9223372036854775808', '-9223372036854775809']) {
      await expect(api.sendMediaMessage!({ chatId, text: '', attachments: [{ kind: 'image', token: 'p' }] }))
        .rejects.toBeInstanceOf(MaxProviderError)
    }
    await expect(api.sendMediaMessage!({ chatId: '900', text: '', attachments: [] })).rejects.toBeInstanceOf(MaxProviderError)
    await expect(api.sendMediaMessage!({ chatId: '900', text: '', attachments: Array.from({ length: 11 }, () => ({ kind: 'image', token: 'p' })) }))
      .rejects.toBeInstanceOf(MaxProviderError)
    await expect(api.sendMediaMessage!({ chatId: '900', text: '', attachments: [{ kind: 'image', token: '' }] }))
      .rejects.toBeInstanceOf(MaxProviderError)
  })

  test('keeps provider upload and send failures retryable without exposing tokens', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ message: token }, 503) })
    await expect(api.uploadImage!({ bytes: Uint8Array.of(1), contentType: 'image/jpeg', fileName: 'backup.jpg' }))
      .rejects.toMatchObject({ retryable: true, status: 503 })
    await expect(api.sendMediaMessage!({ chatId: '900', text: '', attachments: [{ kind: 'image', token: 'sensitive-media-token' }] }))
      .rejects.toMatchObject({ retryable: true, status: 503 })
    await expect(api.sendMediaMessage!({ chatId: '900', text: '', attachments: [{ kind: 'image', token: 'sensitive-media-token' }] }))
      .rejects.not.toThrow('sensitive-media-token')
  })

  test('accepts the live-shaped send response with the provider identity in message body', async () => {
    const api = createMaxApi(token, {
      fetch: async () => response({ message: {
        sender: { user_id: 42 },
        recipient: { chat_id: 900, chat_type: 'dialog', user_id: 77 },
        body: { mid: 'live-send-message-1', attachments: [] },
      } }),
    })

    await expect(api.sendVideoMessage!({ userId: '77', text: 'Видео', uploadToken: 'upload-token-1' }))
      .resolves.toEqual({ messageId: 'live-send-message-1' })
  })

  test('rejects malformed upload data and never exposes capability values in provider errors', async () => {
    const capabilityToken = 'secret-upload-token'
    const malformed = createMaxApi(token, { fetch: async () => response({ url: 'http://unsafe.example/upload', token: capabilityToken }) })
    await expect(malformed.createVideoUpload!()).rejects.toMatchObject({ name: 'MaxProviderError', retryable: false })
    await expect(malformed.createVideoUpload!()).rejects.not.toThrow(capabilityToken)

    const malformedMessage = createMaxApi(token, { fetch: async () => response({ message: { id: '' } }) })
    await expect(malformedMessage.sendVideoMessage!({ userId: '77', text: 'ok', uploadToken: capabilityToken }))
      .rejects.toMatchObject({ name: 'MaxProviderError', retryable: false })
    await expect(malformedMessage.sendVideoMessage!({ userId: '77', text: 'ok', uploadToken: capabilityToken }))
      .rejects.not.toThrow(capabilityToken)
  })

  test('resolves a live-shaped file image with a numeric fileId and rejects invalid numeric fileIds', async () => {
    const message = (fileId: unknown) => ({ messages: [{
      sender: { user_id: 42 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 99 }, body: {
        mid: 'live-file/1', attachments: [
          { type: 'file', payload: { fileId, token: 'rotating-file', url: 'https://fd.oneme.ru/file' }, filename: 'photo.png', size: 9 },
        ],
      },
    }] })

    const api = createMaxApi(token, { fetch: async () => response(message(12345)) })
    await expect(api.getMessage('live-file/1')).resolves.toEqual({
      messageId: 'live-file/1', senderId: '42', recipientId: '99', recipientType: 'dialog', text: null, attachments: [
        { kind: 'file', providerAttachmentId: '12345', filename: 'photo.png', declaredSize: 9, url: 'https://fd.oneme.ru/file' },
      ],
    })

    for (const fileId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const invalid = createMaxApi(token, { fetch: async () => response(message(fileId)) })
      await expect(invalid.getMessage('live-file/1')).rejects.toMatchObject({ name: 'MaxProviderError', retryable: false })
    }
  })

  test('looks up a live-shaped video and resolves its exact encoded rotating token', async () => {
    const requests: Request[] = []
    const api = createMaxApi(token, { fetch: async (input, init) => {
      const request = new Request(input, init)
      requests.push(request)
      if (requests.length === 1) return response({ messages: [{ sender: { user_id: 42 }, recipient: { chat_id: null, chat_type: 'dialog', user_id: 99 }, body: {
        mid: 'm.dotted', attachments: [{ type: 'video', payload: { id: 123, token: 'rotating/token', url: 'https://v.oneme.ru/current', duration: 7, width: 1280, height: 720 } }],
      } }] })
      return response({ width: 720, height: 1_280, thumbnail: { url: 'https://i.oneme.ru/thumb.jpg?sig=private', photo_id: 987654321, token: 'thumbnail-secret' }, videos: [{ url: 'https://maxvd123.okcdn.ru/video.mp4?sig=opaque', width: 1280, height: 720, duration: 7000, size: 12_345 }] })
    } })

    const message = await api.getMessage('m.dotted')
    expect(message.attachments).toEqual([{ kind: 'video', providerAttachmentId: '123', currentToken: 'rotating/token', inboundDurationSeconds: 7, width: 1280, height: 720 }])
    const video = await api.getVideo!('rotating/token')
    expect(video).toMatchObject({ width: 720, height: 1_280, thumbnailUrl: 'https://i.oneme.ru/thumb.jpg?sig=private' })
    expect(JSON.stringify(video)).not.toContain('thumbnail-secret')
    expect(JSON.stringify(video)).not.toContain('987654321')
    expect(video.renditions[0]).toMatchObject({ url: 'https://maxvd123.okcdn.ru/video.mp4?sig=opaque', height: 720 })
    expect(requests[0]!.url).toBe('https://platform-api2.max.ru/messages?message_ids=m.dotted')
    expect(requests[1]!.url).toBe('https://platform-api2.max.ru/videos/rotating%2Ftoken')
    expect(requests.every((request) => request.headers.get('authorization') === token)).toBe(true)
  })

  test('normalizes the live object-shaped urls.mp4_720 response family', async () => {
    const api = createMaxApi(token, { fetch: async () => response({
      urls: {
        mp4_1080: 'https://maxvd123.okcdn.ru/video-1080.mp4?sig=opaque',
        mp4_720: 'https://maxvd123.okcdn.ru/video-720.mp4?sig=opaque',
      },
      duration: 7000,
    }) })

    await expect(api.getVideo!('rotating/token')).resolves.toEqual({
      width: null,
      height: null,
      durationMs: 7000,
      thumbnailUrl: null,
      renditions: [
        { url: 'https://maxvd123.okcdn.ru/video-1080.mp4?sig=opaque', width: null, height: 1080, contentLength: null },
        { url: 'https://maxvd123.okcdn.ru/video-720.mp4?sig=opaque', width: null, height: 720, contentLength: null },
      ],
    })
  })

  test('normalizes an isolated 1080 rendition and preserves unknown height for unparseable keys', async () => {
    const api = createMaxApi(token, { fetch: async () => response({ urls: {
      mp4_1080: 'https://maxvd123.okcdn.ru/video-1080.mp4?sig=opaque',
      delivery_profile: 'https://maxvd123.okcdn.ru/video-unknown.mp4?sig=opaque',
    } }) })
    const result = await api.getVideo!('synthetic-token')
    expect(result.renditions).toEqual([
      { url: 'https://maxvd123.okcdn.ru/video-1080.mp4?sig=opaque', width: null, height: 1080, contentLength: null },
      { url: 'https://maxvd123.okcdn.ru/video-unknown.mp4?sig=opaque', width: null, height: null, contentLength: null },
    ])
  })
})

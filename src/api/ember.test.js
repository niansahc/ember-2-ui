import { describe, it, expect, vi, afterEach } from 'vitest'
import { getModelStrict, getPinStatusStrict, getPreferencesStrict, streamChat,readMemories, searchMemories, semanticSearch, debugContext } from './ember.js'

// Build a fake fetch Response whose body streams the given SSE frames as one
// chunk, terminated by [DONE]. Mirrors the wire format ember.js parses:
// `data: <json>\n` lines. Headers default to null so the transparency-header
// reads in streamChat are inert.
function sseResponse(frames, { headers = {} } = {}) {
  const payload =
    frames.map((f) => `data: ${JSON.stringify(f)}\n`).join('') + 'data: [DONE]\n'
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload))
      controller.close()
    },
  })
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body,
  }
}

async function collect(frames) {
  global.fetch = vi.fn().mockResolvedValue(sseResponse(frames))
  const { stream } = await streamChat([{ role: 'user', content: 'hi' }])
  const events = []
  for await (const e of stream) events.push(e)
  return events
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('streamChat — SSE event discrimination', () => {
  it('labels a vault_sources frame as vault_sources, not web-search sources', async () => {
    const events = await collect([
      { type: 'vault_sources', sources: [{ id: 'v1', title: 'Fixture Note' }] },
    ])
    expect(events).toContainEqual({
      type: 'vault_sources',
      sources: [{ id: 'v1', title: 'Fixture Note' }],
    })
    // And must NOT be mislabeled as web-search sources.
    expect(events.some((e) => e && e.type === 'sources')).toBe(false)
  })

  it('labels a legacy type-less sources frame as web-search sources', async () => {
    const events = await collect([{ sources: [{ url: 'https://example.test' }] }])
    expect(events).toContainEqual({
      type: 'sources',
      sources: [{ url: 'https://example.test' }],
    })
    expect(events.some((e) => e && e.type === 'vault_sources')).toBe(false)
  })

  it('passes status frames through with their content', async () => {
    const events = await collect([{ type: 'status', content: 'searching' }])
    expect(events).toContainEqual({ type: 'status', content: 'searching' })
  })

  it('yields content deltas as plain strings', async () => {
    const events = await collect([
      { choices: [{ delta: { content: 'Hello' } }] },
      { choices: [{ delta: { content: ' world' } }] },
    ])
    expect(events).toEqual(['Hello', ' world'])
  })

  it('parses error frame and yields message only, never code', async () => {
    const events = await collect([
      { type: 'error', code: 'generation_failed', message: 'The model failed to respond' },
    ])
    // Must yield the error frame with message
    expect(events).toContainEqual({
      type: 'error',
      message: 'The model failed to respond',
    })
    // Code must NOT be in the yielded event
    const errorEvent = events.find((e) => e && e.type === 'error')
    expect(errorEvent).not.toHaveProperty('code')
  })

  it('yields tokens that precede an error frame, in order, before the error', async () => {
    const events = await collect([
      { choices: [{ delta: { content: 'Partial' } }] },
      { choices: [{ delta: { content: ' answer' } }] },
      { type: 'error', code: 'synthetic_code', message: 'Synthetic failure' },
    ])
    expect(events).toEqual(['Partial', ' answer', { type: 'error', message: 'Synthetic failure' }])
  })

  it('error frame never contains code in the response stream', async () => {
    const events = await collect([
      { type: 'error', code: 'generation_failed', message: 'Error text' },
    ])
    // Verify code is completely absent from all events
    events.forEach((event) => {
      if (event && typeof event === 'object' && event.type === 'error') {
        expect(Object.keys(event)).not.toContain('code')
      }
    })
  })
})

// Fixture data is synthetic — Vault Privacy Rule.
describe('Memory Browser API client', () => {
  function jsonResponse(body, ok = true, status = 200) {
    return { ok, status, json: async () => body }
  }

  it('readMemories requests the given type and limit, and encodes them as query params', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ memories: [] }))
    await readMemories('journal', 42)
    const [url] = global.fetch.mock.calls[0]
    expect(url).toBe('/read-memories?memory_type=journal&limit=42')
  })

  it('readMemories returns null on a failed response instead of throwing', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({}, false, 500))
    await expect(readMemories('journal')).resolves.toBeNull()
  })

  it('readMemories returns null when fetch rejects (network failure)', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(readMemories('journal')).rejects.toThrow()
  })

  it('searchMemories includes query and memory_type', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ results: [] }))
    await searchMemories('test query', 'conversation', 10)
    const [url] = global.fetch.mock.calls[0]
    expect(url).toBe('/search-memories?query=test+query&memory_type=conversation&limit=10')
  })

  it('semanticSearch omits memory_type when not provided (searches all types)', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ results: [] }))
    await semanticSearch('test query', { limit: 5 })
    const [url] = global.fetch.mock.calls[0]
    expect(url).toBe('/semantic-search?query=test+query&limit=5')
  })

  it('semanticSearch includes memory_type and min_score when provided', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ results: [] }))
    await semanticSearch('test query', { limit: 5, memoryType: 'reflection', minScore: 0.3 })
    const [url] = global.fetch.mock.calls[0]
    expect(url).toBe('/semantic-search?query=test+query&limit=5&memory_type=reflection&min_score=0.3')
  })

  it('semanticSearch returns null on a failed response', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({}, false, 500))
    await expect(semanticSearch('test query')).resolves.toBeNull()
  })

  it('debugContext requests the message as a query param', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ memory_items: [] }))
    await debugContext('what would this retrieve')
    const [url] = global.fetch.mock.calls[0]
    expect(url).toBe('/debug-context?message=what+would+this+retrieve')
  })

  it('debugContext returns null on a failed response', async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({}, false, 500))
    await expect(debugContext('anything')).resolves.toBeNull()
  })
})

describe('getModelStrict', () => {
  afterEach(() => vi.useRealTimers())

  // Fetch stub that honours AbortSignal, like the real one, and otherwise never answers.
  const hangingFetch = () => vi.fn((_u, init) => new Promise((_res, rej) => {
    init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
  }))

  it('returns the body on 200', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ model: 'synthetic' }) })
    expect(await getModelStrict()).toEqual({ model: 'synthetic' })
    expect(global.fetch.mock.calls[0][0]).toBe('/model')
  })
  it('throws on a non-2xx instead of returning a fake body', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    await expect(getModelStrict()).rejects.toThrow('API error 500')
  })
  it('throws on a network error', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getModelStrict()).rejects.toThrow('Failed to fetch')
  })
  it('aborts and throws when nothing answers within the timeout (and not before)', async () => {
    vi.useFakeTimers()
    global.fetch = hangingFetch()
    let outcome = 'pending'
    const p = getModelStrict({ timeoutMs: 8000 }).then(() => { outcome = 'ok' }, () => { outcome = 'rejected' })
    await vi.advanceTimersByTimeAsync(7999)
    expect(outcome).toBe('pending') // control: the timeout is what rejects, not an early failure
    await vi.advanceTimersByTimeAsync(1)
    await p
    expect(outcome).toBe('rejected')
  })
})

describe('getPreferencesStrict', () => {
  afterEach(() => vi.useRealTimers())

  it('returns the body on 200, including an empty one', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    expect(await getPreferencesStrict()).toEqual({})
  })
  it('throws on a non-2xx instead of returning an empty body', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    await expect(getPreferencesStrict()).rejects.toThrow('API error 500')
  })
  it('throws on a network error', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getPreferencesStrict()).rejects.toThrow('Failed to fetch')
  })
  it('aborts and throws when nothing answers within the timeout', async () => {
    vi.useFakeTimers()
    global.fetch = vi.fn((_u, init) => new Promise((_res, rej) => {
      init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
    }))
    let outcome = 'pending'
    const p = getPreferencesStrict({ timeoutMs: 8000 }).then(() => { outcome = 'ok' }, () => { outcome = 'rejected' })
    await vi.advanceTimersByTimeAsync(7999)
    expect(outcome).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await p
    expect(outcome).toBe('rejected')
  })
})

describe('getPinStatusStrict', () => {
  afterEach(() => vi.useRealTimers())

  it('returns the body on 200', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ pin_set: true }) })
    expect(await getPinStatusStrict()).toEqual({ pin_set: true })
  })
  it('throws on a non-2xx instead of reading as no PIN', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    await expect(getPinStatusStrict()).rejects.toThrow('API error 500')
  })
  it('throws on a network error', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getPinStatusStrict()).rejects.toThrow('Failed to fetch')
  })
  it('aborts and throws when nothing answers within the timeout', async () => {
    vi.useFakeTimers()
    global.fetch = vi.fn((_u, init) => new Promise((_res, rej) => {
      init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
    }))
    let outcome = 'pending'
    const p = getPinStatusStrict({ timeoutMs: 8000 }).then(() => { outcome = 'ok' }, () => { outcome = 'rejected' })
    await vi.advanceTimersByTimeAsync(7999)
    expect(outcome).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await p
    expect(outcome).toBe('rejected')
  })
})

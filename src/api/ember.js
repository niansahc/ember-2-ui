/**
 * src/api/ember.js: API client for the Ember-2 FastAPI backend.
 *
 * All fetch calls in the app go through this file. The backend exposes
 * two URL namespaces:
 *   • /v1/... : OpenAI-compatible endpoints (chat, service, provider keys)
 *   • /...    : Ember-native endpoints (model, ingest, memory, health)
 * Functions here use API_URL (/v1) for the first and bare paths for the second.
 *
 * URL strategy: every endpoint is same-origin. In dev (Vite on :3000) the
 * proxy block in vite.config.js forwards /v1, /model, /ingest, etc. to the
 * FastAPI backend on :8000. In production the FastAPI server itself serves
 * the built UI from / and the API from the same origin. So we deliberately
 * do NOT hardcode http://localhost:8000; that would create a cross-origin
 * request from a UI loaded over 127.0.0.1 (which CSP `connect-src 'self'`
 * would correctly reject) and break the partner-install scenario where the
 * backend listens on a different host.
 *
 * Auth: every request includes an `Authorization: Bearer <key>` header via authHeaders().
 * The key is baked into the bundle at build time from the system keyring
 * by scripts/build-with-key.js; it lives in import.meta.env.VITE_EMBER_API_KEY
 * after Vite's compile-time env replacement. We no longer rely on the
 * backend injecting an inline `<script>window.__EMBER_API_KEY__=...</script>`
 * into the served HTML; that was incompatible with `script-src 'self'` CSP.
 */

import { isValidConversationId } from '../utils/conversationId.js'
import { PIN_COPY } from '../utils/pinCopy.js'

const API_URL = import.meta.env.VITE_EMBER_API_URL || '/v1'
const API_KEY = import.meta.env.VITE_EMBER_API_KEY || ''
const SSE_CONTRACT_VERSION = 3 // ADR-040: SSE wire contract version

if (!API_KEY) {
  console.warn(
    '[ember.js] VITE_EMBER_API_KEY was not baked into this build.\n' +
    'Authenticated API calls will fail.\n' +
    'Run `npm run build` (which pulls the key from the system keyring) instead\n' +
    'of bare `vite build`, or set VITE_EMBER_API_KEY in .env for `npm run dev`.',
  )
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * A failed call to the Ember API, carrying enough structure for the UI to say
 * something specific about what went wrong.
 *
 * Before this existed, streamChat threw `new Error('API error 500: ...')` and
 * useChat swallowed it with a bare catch, so a dead backend, a stale API key,
 * a rate limit, and a broken generation pipeline were all the same event as
 * far as the UI was concerned. They are not: each one has a different thing
 * the user should go do about it.
 *
 * This class deliberately carries facts only (kind, status, body). The
 * user-facing wording lives in src/utils/chatError.js so it can be unit
 * tested without a browser, and so the API client does not accumulate
 * opinions about copy. See ADR 0003.
 */
export class EmberApiError extends Error {
  constructor(kind, { status = null, body = '', cause = undefined } = {}) {
    super(`Ember API ${kind}${status ? ` (HTTP ${status})` : ''}`)
    this.name = 'EmberApiError'
    /** @type {'unreachable'|'generation_failed'|'unauthorized'|'rate_limited'|'invalid_id'|'unknown'} */
    this.kind = kind
    this.status = status
    this.body = body
    if (cause !== undefined) this.cause = cause
  }
}

/**
 * Classify an HTTP status into a failure kind.
 *
 * 5xx is `generation_failed` rather than a generic server error because in
 * this app that is overwhelmingly what it means: the FastAPI process answered,
 * so it is up, but something downstream (usually the model provider) did not.
 * That distinction is the whole point: a 200 on /api/health tells you nothing
 * about whether the model is reachable.
 */
function kindForStatus(status) {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'generation_failed'
  return 'unknown'
}

// ---------------------------------------------------------------------------
// Chat: streaming SSE
// ---------------------------------------------------------------------------

/**
 * Stream a chat response from the Ember API.
 * Yields text chunks as they arrive.
 */
export async function streamChat(messages, { sessionId = '', signal, bareMode, vaultEnabled } = {}) {
  const body = { model: 'ember', messages, stream: true }
  if (bareMode != null) body.bare_mode = bareMode
  if (vaultEnabled != null) body.vault_enabled = vaultEnabled

  let res
  try {
    res = await fetch(`${API_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
        ...(sessionId && { 'X-Session-ID': sessionId }),
      },
      body: JSON.stringify(body),
      signal,
    })
  } catch (err) {
    // A user-initiated abort is not a failure and must not become an error
    // bubble; let it propagate untouched so the caller can ignore it.
    if (err?.name === 'AbortError') throw err
    // fetch only rejects on transport-level problems: the process is not
    // listening, DNS failed, the socket died. Nothing answered at all.
    throw new EmberApiError('unreachable', { cause: err })
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new EmberApiError(kindForStatus(res.status), {
      status: res.status,
      body: text,
    })
  }

  // Transparency headers: canonical names from the backend (G).
  const usedWebSearch = res.headers.get('x-ember-web-search') === 'true'
  const usedVault = res.headers.get('x-ember-vault-used') === 'true'
  const usedVision = res.headers.get('x-ember-vision-used') === 'true'

  // SSE stream parser. Tokens arrive as `data: {...}\n` lines, but network
  // chunks don't respect line boundaries: a chunk can end mid-line. The
  // buffer holds the trailing incomplete line; pop() removes it from the
  // array and saves it for the next read.
  async function* chunks() {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      // Last element is either empty (line ended with \n) or an incomplete
      // line; stash it back in the buffer for the next chunk.
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const data = line.slice(6)
        if (data === '[DONE]') return

        try {
          const parsed = JSON.parse(data)

          // Status events: searching, verifying, refining
          if (parsed.type === 'status') {
            yield { type: 'status', content: parsed.content }
            continue
          }

          // Vault sources event: citations from vault-grounded responses.
          // G ships this as { type: 'vault_sources', sources: [...] }.
          // MUST be discriminated before the legacy web-search frame below:
          // a vault_sources frame also carries `sources`, so a bare presence
          // check would swallow it and mislabel vault citations as web search.
          if (parsed.type === 'vault_sources' && parsed.sources) {
            yield { type: 'vault_sources', sources: parsed.sources }
            continue
          }

          // Legacy web-search sources frame: `{ sources: [...] }` with no
          // `type`. Kept as an explicit fallback for the type-less shape;
          // reached only after the typed vault_sources branch above.
          if (parsed.sources) {
            yield { type: 'sources', sources: parsed.sources }
            continue
          }

          // Error frame: `{ type: 'error', code: '...', message: '...' }`.
          // The code field is for backend diagnostics only; never expose it to UI.
          // Yield only the message for user-facing display.
          if (parsed.type === 'error' && parsed.message) {
            yield { type: 'error', message: parsed.message }
            continue
          }

          const content = parsed.choices?.[0]?.delta?.content
          if (content) yield content
        } catch {
          // Skip malformed chunks
        }
      }
    }
  }

  return { stream: chunks(), usedWebSearch, usedVault, usedVision }
}

// ---------------------------------------------------------------------------
// Connection check
// ---------------------------------------------------------------------------

/** Fetch the backend version string from /api/health. Returns '' on failure. */
export async function getVersion() {
  try {
    const res = await fetch('/api/health', {
      headers: authHeaders(),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return ''
    const data = await res.json()
    const v = data.version || ''
    // Filter out placeholder values from backend
    if (!v || v === 'unknown' || v === 'vunknown') return ''
    return v
  } catch {
    return ''
  }
}

/** Quick liveness probe; Splash uses this to decide when the backend is ready. */
export async function checkConnection() {
  try {
    const res = await fetch('/api/health', {
      headers: authHeaders(),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return { ok: false }
    const data = await res.json().catch(() => ({}))
    return { ok: true, model: data.model || 'unknown' }
  } catch {
    return { ok: false }
  }
}

// ---------------------------------------------------------------------------
// Service health (ServiceStatus indicator)
// ---------------------------------------------------------------------------

/**
 * Poll service health for the status indicator. Reads the existing
 * /api/health endpoint: G is adding a `docker` field alongside the
 * existing `status` and `model` fields. Until shipped, the UI treats
 * a missing `docker` field as "unknown".
 *
 * Returns { api: "ok"|"down", docker: "ok"|"down"|"unknown" }
 */
export async function getServiceHealth() {
  try {
    const res = await fetch('/api/health', {
      headers: authHeaders(),
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) return { api: 'down', docker: 'unknown' }
    const data = await res.json().catch(() => ({}))
    return {
      api: 'ok',
      docker: data.docker || 'unknown',
    }
  } catch {
    return { api: 'down', docker: 'unknown' }
  }
}

/**
 * Restart a named service. G is building POST /v1/service/{name}/restart.
 * Mocked in Playwright via page.route() until shipped.
 */
export async function restartService(name) {
  const res = await fetch(`${API_URL}/service/${encodeURIComponent(name)}/restart`, {
    method: 'POST',
    headers: { ...authHeaders() },
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `Restart failed (${res.status})`)
  }
  return await res.json()
}

/**
 * Shut down the API server. G is building POST /v1/service/shutdown.
 * After this call the backend stops; the dots will go dark on next poll.
 */
export async function shutdownService() {
  const res = await fetch(`${API_URL}/service/shutdown`, {
    method: 'POST',
    headers: { ...authHeaders() },
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `Shutdown failed (${res.status})`)
  }
  return await res.json()
}

// ---------------------------------------------------------------------------
// Model info
// ---------------------------------------------------------------------------

/** Get current active model name. Hits /model (Ember-native, not /v1). */
export async function getModel() {
  try {
    const res = await fetch('/model', { headers: authHeaders() })
    return await res.json()
  } catch {
    return { model: 'unknown' }
  }
}

/** Run a request, aborting it when nothing answers within timeoutMs. */
async function withTimeout(timeoutMs, request) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await request(ctrl.signal)
  } finally {
    clearTimeout(timer)
  }
}

// Throws on a non-2xx, a network error, or no answer within timeoutMs.
function fetchJsonStrict(url, { timeoutMs = 8000 } = {}) {
  return withTimeout(timeoutMs, async (signal) => {
    const res = await fetch(url, { headers: authHeaders(), signal })
    if (!res.ok) throw new Error(`API error ${res.status}`)
    return await res.json()
  })
}

/**
 * Strict variant for the Settings model list, so the UI can show an error state
 * instead of waiting forever. getModel() above stays soft for callers that
 * only want a best-effort name.
 */
export function getModelStrict(options) {
  return fetchJsonStrict('/model', options)
}

/** Switch the active model. Hits /model (Ember-native, not /v1). */
export async function setModel(model) {
  try {
    const res = await fetch('/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ model }),
    })
    return await res.json()
  } catch {
    return { ok: false }
  }
}

// ---------------------------------------------------------------------------
// Cloud provider keys
// ---------------------------------------------------------------------------

/** Check if a cloud provider API key is configured. */
export async function getProviderKey(provider) {
  try {
    const res = await fetch(`/provider-key/${provider}`, { headers: authHeaders() })
    if (!res.ok) return { configured: false }
    return await res.json()
  } catch {
    return { configured: false }
  }
}

/** Store a cloud provider API key (Anthropic, OpenAI, etc.). */
export async function setProviderKey(provider, apiKey) {
  const res = await fetch('/provider-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ provider, api_key: apiKey }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Remove a cloud provider API key. */
export async function deleteProviderKey(provider) {
  const res = await fetch(`/provider-key/${provider}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  return await res.json()
}

// ---------------------------------------------------------------------------
// Conversations: session CRUD
// ---------------------------------------------------------------------------

/** List recent conversations (Sidebar uses this). */
export async function getConversations(limit = 50) {
  const res = await fetch(`${API_URL}/conversations?limit=${limit}`, {
    headers: authHeaders(),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  const data = await res.json()
  return data.conversations || []
}

/**
 * Refuse to build a /conversations/{id} URL from an id that is not one.
 * A boolean here used to become /conversations/false; now it throws before
 * any request is made. `kind: 'invalid_id'` has no user-facing copy on
 * purpose: callers filter ids at the edge, so reaching this is a bug to see
 * in the console, not something to explain to the user.
 */
function assertConversationId(id) {
  if (!isValidConversationId(id)) {
    throw new EmberApiError('invalid_id', { body: `not a conversation id: ${typeof id}` })
  }
}

/** Fetch the full message history for a conversation. */
export async function getConversationTurns(sessionId) {
  assertConversationId(sessionId)
  const res = await fetch(`${API_URL}/conversations/${sessionId}`, {
    headers: authHeaders(),
  })
  if (!res.ok) {
    // EmberApiError carries the status so callers can tell "this conversation
    // is gone" (404) from "the backend hiccuped" (everything else).
    throw new EmberApiError(kindForStatus(res.status), { status: res.status })
  }
  const data = await res.json()
  // Require turns to be present in the response; missing means malformed
  if (!Array.isArray(data.turns)) {
    throw new Error(`Invalid conversation response: missing or invalid turns`)
  }
  return data.turns
}

/** Rename a conversation (Sidebar context menu). */
export async function renameConversation(sessionId, title) {
  assertConversationId(sessionId)
  const res = await fetch(`${API_URL}/conversations/${sessionId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ title }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Delete a conversation (Sidebar context menu). */
export async function deleteConversation(sessionId) {
  assertConversationId(sessionId)
  const res = await fetch(`${API_URL}/conversations/${sessionId}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

// ---------------------------------------------------------------------------
// Projects: CRUD
// ---------------------------------------------------------------------------

/** List all projects (Sidebar project view). */
export async function getProjects() {
  const res = await fetch(`${API_URL}/projects`, { headers: authHeaders() })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  const data = await res.json()
  return data.projects || []
}

/** Create a new project with a name and accent color. */
export async function createProject(name, color = '#ff8c00') {
  const res = await fetch(`${API_URL}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ name, color }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Move a conversation into a project (deferred assignment from useChat). */
export async function moveConversationToProject(conversationId, projectId) {
  assertConversationId(conversationId)
  const res = await fetch(`${API_URL}/conversations/${conversationId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ project_id: projectId }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

// ---------------------------------------------------------------------------
// Security / PIN
// ---------------------------------------------------------------------------

/**
 * Check whether a PIN is set. Throws on failure, which must not read as "no
 * PIN". A reply without true or false counts as a failure.
 */
export async function getPinStatusStrict(options) {
  const status = await fetchJsonStrict(`${API_URL}/security/pin/status`, options)
  if (typeof status?.pin_set !== 'boolean') throw new Error('PIN status reply has no true or false')
  return status
}

/** Set the first PIN + recovery passphrase. The error's `status` is 409 when a PIN already exists. */
export async function setPin(pin, recoveryPassphrase) {
  const res = await fetch(`${API_URL}/security/pin/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ pin, recovery_passphrase: recoveryPassphrase }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw Object.assign(new Error(data.detail || `Error ${res.status}`), { status: res.status })
  }
  return await res.json()
}

/**
 * Verify a PIN attempt. Returns { valid, locked }.
 * 429 = rate-limited lockout (5 min); the lock screen shows a
 * different UI state when `locked: true`, so we map it here
 * instead of throwing.
 * Throws when the PIN could not be checked (any other error, no answer, or a
 * reply without true or false): that must not read as a wrong PIN.
 */
export function verifyPin(pin, { timeoutMs = 8000 } = {}) {
  return withTimeout(timeoutMs, async (signal) => {
    const res = await fetch(`${API_URL}/security/pin/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
      signal,
    })
    if (res.status === 429) return { valid: false, locked: true }
    if (!res.ok) throw new Error(`API error ${res.status}`)
    const result = await res.json()
    if (typeof result?.valid !== 'boolean') throw new Error('PIN check reply has no true or false')
    return result
  })
}

/**
 * Recovery flow: verify passphrase and set a new PIN.
 * Throws with a user-facing message: the backend's own reason when it gives
 * one as text, except 429 (rate-limited lockout, 5 min window).
 */
export async function recoverPin(recoveryPassphrase, newPin) {
  let res
  try {
    res = await fetch(`${API_URL}/security/pin/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ recovery_passphrase: recoveryPassphrase, new_pin: newPin }),
    })
  } catch (cause) {
    throw new Error(PIN_COPY.recoverFailed, { cause })
  }
  if (res.status === 429) throw new Error('Too many attempts. Try again in 5 minutes.')
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail
    throw new Error(typeof detail === 'string' && detail ? detail : PIN_COPY.recoverFailed)
  }
}

/**
 * Get disk encryption status for the host device.
 * Backend endpoint GET /v1/system/disk-encryption is in flight with G.
 * Contract: { enabled: bool, platform: "windows"|"darwin"|"linux"|"unknown",
 *             method: "bitlocker"|"filevault"|"luks"|null }.
 * Returns { ok: false } on network/parse error so Settings can show the
 * error copy without throwing.
 */
export async function getDiskEncryption() {
  try {
    const res = await fetch(`${API_URL}/system/disk-encryption`, {
      headers: { ...authHeaders() },
    })
    if (!res.ok) return { ok: false }
    const data = await res.json()
    return { ok: true, ...data }
  } catch {
    return { ok: false }
  }
}

/**
 * Change an existing PIN. Requires the current PIN for re-auth.
 * Backend endpoint POST /v1/security/pin/change is implemented by G, wired
 * behind the same rate limiter as /pin/verify. Until that ships, Playwright
 * intercepts this route via page.route() to mock the response.
 */
export async function changePin(currentPin, newPin) {
  const res = await fetch(`${API_URL}/security/pin/change`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ current_pin: currentPin, new_pin: newPin }),
  })
  if (res.status === 429) throw new Error('Too many attempts. Try again in 5 minutes.')
  if (res.status === 403) throw new Error('Current PIN is incorrect')
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `Error ${res.status}`)
  }
  return await res.json()
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** Fetch tasks, optionally filtered by status. Used by the Sidebar task tray. */
export async function getTasks({ status } = {}) {
  try {
    const params = status ? `?status=${status}` : ''
    const res = await fetch(`${API_URL}/tasks${params}`, { headers: authHeaders() })
    if (!res.ok) return []
    const data = await res.json()
    return data.tasks || []
  } catch {
    return []
  }
}

/** Mark a task as completed/pending (checkbox in the task tray). */
export async function updateTaskStatus(taskId, status) {
  const res = await fetch(`${API_URL}/tasks/${taskId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ status }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Delete a task (swipe-to-dismiss in the tray). */
export async function deleteTask(taskId) {
  const res = await fetch(`${API_URL}/tasks/${taskId}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
}

// ---------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------

/** Get all user preferences. Returns {} on failure (soft-fail by design). */
export async function getPreferences() {
  try {
    const res = await fetch(`${API_URL}/preferences`, { headers: authHeaders() })
    if (!res.ok) return {}
    return await res.json()
  } catch {
    return {}
  }
}

/** Strict variant, because {} is also what a new vault returns. */
export function getPreferencesStrict(options) {
  return fetchJsonStrict(`${API_URL}/preferences`, options)
}

/** Partial-update preferences (PATCH merge). Returns {} on failure. */
export async function updatePreferences(updates) {
  try {
    const res = await fetch(`${API_URL}/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(updates),
    })
    if (!res.ok) return {}
    return await res.json()
  } catch {
    return {}
  }
}

// ---------------------------------------------------------------------------
// Thinking setting (ember-2 PR #316)
// ---------------------------------------------------------------------------
//
// Unlike getPreferences/updatePreferences these THROW on failure. The toggle
// needs to tell "off" from "couldn't read" and to roll back a failed write, and
// a soft-fail to {} can do neither (ADR 0003: surface failures).

/** Read the throw-on-failure error out of a non-2xx response. */
async function thinkingError(res) {
  let detail = ''
  try {
    detail = (await res.json()).detail || ''
  } catch {}
  return new Error(detail || `API error ${res.status}`)
}

/** GET /v1/settings/thinking -> { enabled, model, supported, cloud }. */
export async function getThinking() {
  const res = await fetch(`${API_URL}/settings/thinking`, { headers: authHeaders() })
  if (!res.ok) throw await thinkingError(res)
  return await res.json()
}

/** POST /v1/settings/thinking { enabled } -> same body as GET. Applies from the next message. */
export async function setThinking(enabled) {
  const res = await fetch(`${API_URL}/settings/thinking`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ enabled }),
  })
  if (!res.ok) throw await thinkingError(res)
  return await res.json()
}

// ---------------------------------------------------------------------------
// File upload
// ---------------------------------------------------------------------------

/**
 * Upload a document for ingestion into the vault.
 * Returns { status, filename, chunks } for documents.
 */
export async function uploadDocument(file) {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/ingest/upload', {
    method: 'POST',
    headers: authHeaders(),
    body: form,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Upload failed ${res.status}: ${text}`)
  }
  return await res.json()
}

// ---------------------------------------------------------------------------
// Lodestone
// ---------------------------------------------------------------------------

/** Create a lodestone record (core identity fact). */
export async function createLodestone(value, taxonomyCategory, source = 'onboarding') {
  const res = await fetch(`${API_URL}/lodestone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ value, taxonomy_category: taxonomyCategory, source }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Update a lodestone record (edit text, confirm, dismiss, flag as noise). */
export async function updateLodestone(recordId, updates) {
  const res = await fetch(`${API_URL}/lodestone/${recordId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(updates),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `API error ${res.status}`)
  }
  return await res.json()
}

/** Fetch all lodestone records (Memory tab panel). */
export async function getLodestone() {
  const res = await fetch(`${API_URL}/lodestone`, { headers: authHeaders() })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Write a memory record to the vault (Onboarding uses this). */
export async function writeMemory(text, memoryType = 'profile') {
  const res = await fetch('/write-memory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ text, memory_type: memoryType }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

/** Write a state record to the vault (metadata is freeform: backend stores as JSON). */
export async function writeState(type, text, { source = 'ui', tags = [], metadata = {} } = {}) {
  const res = await fetch('/write-state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ type, text, source, tags, metadata }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return await res.json()
}

// ---------------------------------------------------------------------------
// Developer vault switcher (dev mode only)
// ---------------------------------------------------------------------------

/**
 * Check whether dev mode is active and which vault is loaded.
 * G is building GET /v1/developer/status.
 * Returns { dev_mode, active_vault: { label, path }, available_vaults }.
 */
export async function getDeveloperStatus() {
  try {
    const res = await fetch(`${API_URL}/developer/status`, { headers: authHeaders() })
    if (!res.ok) return { dev_mode: false }
    return await res.json()
  } catch {
    return { dev_mode: false }
  }
}

/**
 * Swap to a different vault. G is building POST /v1/developer/vault/swap.
 */
export async function swapVault(vaultLabel) {
  const res = await fetch(`${API_URL}/developer/vault/swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ vault_label: vaultLabel }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `Swap failed (${res.status})`)
  }
  return await res.json()
}

/**
 * Launch the Ember installer on the user's machine.
 */
export async function launchInstaller() {
  const res = await fetch(`${API_URL}/launch-installer`, {
    method: 'POST',
    headers: { ...authHeaders() },
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `Launch failed (${res.status})`)
  }
  return await res.json()
}

/**
 * Get vault storage stats -- current size and 30-day projection.
 */
export async function getVaultStorage() {
  const res = await fetch(`${API_URL}/vault/storage`, {
    headers: authHeaders(),
  })
  if (!res.ok) return null
  return await res.json()
}

// ---------------------------------------------------------------------------
// Memory Browser (Settings > Memory tab): read-only vault inspection.
// All four return null on failure rather than throwing, so a caller fetching
// many of these in parallel (one per memory type, for counts) can treat each
// as independently fail-soft instead of taking down the whole panel.
// ---------------------------------------------------------------------------

/** Browse-by-type: raw canonical JSON records for one memory type. No tier/authorship; those columns live only in the SQLite vector index, never the JSON file. */
export async function readMemories(memoryType, limit = 20) {
  const params = new URLSearchParams({ memory_type: memoryType, limit: String(limit) })
  const res = await fetch(`/read-memories?${params}`, { headers: authHeaders() })
  if (!res.ok) return null
  return await res.json()
}

/** Keyword (whole-word overlap) search within a single memory type. Same record shape/gaps as readMemories. */
export async function searchMemories(query, memoryType, limit = 20) {
  const params = new URLSearchParams({ query, memory_type: memoryType, limit: String(limit) })
  const res = await fetch(`/search-memories?${params}`, { headers: authHeaders() })
  if (!res.ok) return null
  return await res.json()
}

/**
 * Semantic (embedding) search. memoryType omitted searches all types.
 * Results include tier/authorship for the SQLite-backed types (conversation,
 * profile, reflection, journal, ingested), absent for the rest.
 */
export async function semanticSearch(query, { limit = 20, memoryType, minScore } = {}) {
  const params = new URLSearchParams({ query, limit: String(limit) })
  if (memoryType) params.set('memory_type', memoryType)
  if (minScore != null) params.set('min_score', String(minScore))
  const res = await fetch(`/semantic-search?${params}`, { headers: authHeaders() })
  if (!res.ok) return null
  return await res.json()
}

/**
 * Preview what the real retrieval pipeline would surface for a message.
 * Read-only and not rate-limited, but it runs the actual ContextService
 * pipeline, so a message classified as needing web search will trigger a
 * live web search exactly like a real chat turn would. Nothing is written
 * to the vault and nothing reaches the model.
 */
export async function debugContext(message) {
  const params = new URLSearchParams({ message })
  const res = await fetch(`/debug-context?${params}`, { headers: authHeaders() })
  if (!res.ok) return null
  return await res.json()
}

/** True if an API key was found at boot; Splash uses this to skip auth warnings. */
export const hasApiKey = !!API_KEY

/** Build auth headers. Returns {} if no key; the request will still go out but the backend will reject it. */
function authHeaders() {
  return API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}
}

/**
 * Personal account data client (`/api/v1/me/usage/*` and `/api/v1/pricing`).
 *
 * Self-scoped on the gateway: every call reflects the signed-in user's own
 * usage, monthly quota, and available models. Distinguishes deployments where
 * the personal usage endpoints are not mounted (404/501) from transient
 * gateway failures so the UI degrades cleanly.
 */
import { gatewayUrl } from './gateway'
import { parseQuota } from './session'
import type { Quota } from './session'
import type { Overview } from './dashboard'

export type AccountRange = '24h' | '7d' | '30d' | 'mtd' | '90d' | '365d'

export interface AccountModelRow {
  model: string
  provider: string
  requests: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  cost_usd: number
  hosted: boolean
}

export interface AccountRecentRow {
  timestamp: string
  model: string
  provider: string
  user_agent: string
  status_code: number | null
  prompt_tokens: number
  completion_tokens: number
  cached_input_tokens: number
  cache_creation_tokens: number
  total_tokens: number
  cost_usd: number
}

export interface AvailableModel {
  model: string
  provider: string
  hosted: boolean
  inputCostPerMtok: number
  outputCostPerMtok: number
}

export interface AccountUsageData {
  overview: Overview
  quota?: Quota
  models: AccountModelRow[]
  recent: AccountRecentRow[]
  modelsUnavailable?: boolean
  recentUnavailable?: boolean
  modelsError?: string
  recentError?: string
}

export type AvailableModelsResult =
  | { status: 'ok'; models: AvailableModel[] }
  | { status: 'error'; message: string }

export type AccountUsageResult =
  | { status: 'ok'; data: AccountUsageData }
  | { status: 'unavailable' }
  | { status: 'forbidden'; httpStatus: number }

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseOverview(value: unknown): Overview {
  if (!isRecord(value)) {
    throw new Error('Invalid personal usage overview response.')
  }
  const d = value
  return {
    total_requests: num(d.total_requests),
    total_prompt_tokens: num(d.total_prompt_tokens),
    total_completion_tokens: num(d.total_completion_tokens),
    total_tokens: num(d.total_tokens),
    active_users: num(d.active_users),
    total_cost_usd: num(d.total_cost_usd),
    saved_usd: typeof d.saved_usd === 'number' && Number.isFinite(d.saved_usd) ? d.saved_usd : null,
    savings_ratio: num(d.savings_ratio),
    savings_ratio_applied: d.savings_ratio_applied === true,
  }
}

function parseModels(value: unknown): AccountModelRow[] {
  if (!Array.isArray(value)) throw new Error('Invalid personal models response.')
  return value
    .filter(isRecord)
    .map((d) => ({
      model: str(d.model),
      provider: str(d.provider),
      requests: num(d.requests),
      prompt_tokens: num(d.prompt_tokens),
      completion_tokens: num(d.completion_tokens),
      total_tokens: num(d.total_tokens),
      cost_usd: num(d.cost_usd),
      hosted: d.hosted === true,
    }))
    .filter((row) => row.model !== '')
}

function parseRecent(value: unknown): AccountRecentRow[] {
  if (!Array.isArray(value)) throw new Error('Invalid recent activity response.')
  return value.filter(isRecord).map((d) => ({
    timestamp: str(d.timestamp),
    model: str(d.model),
    provider: str(d.provider),
    user_agent: str(d.user_agent),
    status_code:
      typeof d.status_code === 'number' && Number.isFinite(d.status_code) ? d.status_code : null,
    prompt_tokens: num(d.prompt_tokens),
    completion_tokens: num(d.completion_tokens),
    cached_input_tokens: num(d.cached_input_tokens),
    cache_creation_tokens: num(d.cache_creation_tokens),
    total_tokens: num(d.total_tokens),
    cost_usd: num(d.cost_usd),
  }))
}

type FetchJsonResult =
  | { kind: 'ok'; body: unknown }
  | { kind: 'unavailable' }
  | { kind: 'forbidden'; httpStatus: number }

async function fetchJsonOrUnavailable(
  path: string,
  signal?: AbortSignal,
): Promise<FetchJsonResult> {
  const res = await fetch(gatewayUrl(path), {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (res.status === 404 || res.status === 501) {
    return { kind: 'unavailable' }
  }
  if (res.status === 401 || res.status === 403) {
    return { kind: 'forbidden', httpStatus: res.status }
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('json')) {
    throw new Error('Unexpected response format from gateway.')
  }
  return { kind: 'ok', body: await res.json() }
}

export async function fetchAccountUsage(
  range: AccountRange,
  signal?: AbortSignal,
): Promise<AccountUsageResult> {
  const query = `range=${encodeURIComponent(range)}`
  // Fetch the summary first so unauthorized or unsupported deployments fail
  // fast without issuing unnecessary secondary requests.
  const summaryRes = await fetchJsonOrUnavailable(`api/v1/me/usage/summary?${query}`, signal)
  if (summaryRes.kind === 'unavailable') {
    return { status: 'unavailable' }
  }
  if (summaryRes.kind === 'forbidden') {
    return { status: 'forbidden', httpStatus: summaryRes.httpStatus }
  }
  if (!isRecord(summaryRes.body)) {
    throw new Error('Invalid personal usage summary response.')
  }

  const [modelsSettled, recentSettled] = await Promise.allSettled([
    fetchJsonOrUnavailable(`api/v1/me/usage/models?${query}`, signal),
    // Matches legacy account.html: always displays the caller's latest 20
    // gateway requests regardless of the KPI/model range selector.
    fetchJsonOrUnavailable('api/v1/me/usage/recent?limit=20', signal),
  ])

  let models: AccountModelRow[] = []
  let modelsUnavailable = false
  let modelsError: string | undefined
  if (modelsSettled.status === 'rejected') {
    modelsError =
      modelsSettled.reason instanceof Error
        ? modelsSettled.reason.message
        : 'Could not load usage by model.'
  } else if (modelsSettled.value.kind === 'forbidden') {
    modelsError = `Not authorized to load model breakdown (HTTP ${modelsSettled.value.httpStatus}).`
  } else if (modelsSettled.value.kind === 'unavailable') {
    modelsUnavailable = true
  } else {
    try {
      models = parseModels(modelsSettled.value.body)
    } catch (reason) {
      modelsError = reason instanceof Error ? reason.message : 'Invalid personal models response.'
    }
  }

  let recent: AccountRecentRow[] = []
  let recentUnavailable = false
  let recentError: string | undefined
  if (recentSettled.status === 'rejected') {
    recentError =
      recentSettled.reason instanceof Error
        ? recentSettled.reason.message
        : 'Could not load recent activity.'
  } else if (recentSettled.value.kind === 'forbidden') {
    recentError = `Not authorized to load recent activity (HTTP ${recentSettled.value.httpStatus}).`
  } else if (recentSettled.value.kind === 'unavailable') {
    recentUnavailable = true
  } else {
    try {
      recent = parseRecent(recentSettled.value.body)
    } catch (reason) {
      recentError = reason instanceof Error ? reason.message : 'Invalid recent activity response.'
    }
  }

  return {
    status: 'ok',
    data: {
      overview: parseOverview(summaryRes.body.overview),
      quota: parseQuota(summaryRes.body.quota),
      models,
      recent,
      modelsUnavailable,
      recentUnavailable,
      modelsError,
      recentError,
    },
  }
}

export async function fetchAvailableModels(signal?: AbortSignal): Promise<AvailableModelsResult> {
  try {
    const res = await fetch(gatewayUrl('api/v1/pricing?used=0'), {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (res.status === 401 || res.status === 403) {
      return { status: 'error', message: `Not authorized to load model pricing (HTTP ${res.status}).` }
    }
    if (!res.ok) {
      return { status: 'error', message: `Could not load model catalog (HTTP ${res.status}).` }
    }
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('json')) {
      return { status: 'error', message: 'Unexpected response format from model catalog.' }
    }
    const body: unknown = await res.json()
    const raw = Array.isArray(body)
      ? body
      : isRecord(body) && Array.isArray(body.models)
        ? body.models
        : null
    if (raw === null) {
      return { status: 'error', message: 'Invalid model catalog payload.' }
    }
    return {
      status: 'ok',
      models: raw
        .filter(isRecord)
        .map((d) => ({
          model: str(d.model),
          provider: str(d.provider),
          hosted: d.hosted === true,
          inputCostPerMtok: num(d.input_cost_per_mtok ?? d.inputCostPerMtok),
          outputCostPerMtok: num(d.output_cost_per_mtok ?? d.outputCostPerMtok),
        }))
        .filter((row) => row.model !== ''),
    }
  } catch (reason) {
    if (signal?.aborted) throw reason
    return {
      status: 'error',
      message: reason instanceof Error ? reason.message : 'Could not load model catalog.',
    }
  }
}

export interface AccountKey {
  id: string
  name: string
  group: string
  status: string
  creationDate: string
  expirationDate: string
  lastUsedAt: string
}

export type AccountKeysListResult =
  | { status: 'ok'; keys: AccountKey[] }
  | { status: 'unavailable' }
  | { status: 'forbidden'; message: string }
  | { status: 'error'; message: string }

function parseAccountKey(value: unknown): AccountKey | null {
  if (!isRecord(value)) return null
  const id = str(value.id).trim()
  if (!id) return null
  return {
    id,
    name: str(value.name),
    group: str(value.subscription || value.group),
    status: str(value.status || 'active'),
    creationDate: str(value.creationDate || value.created_at),
    expirationDate: str(value.expirationDate || value.expires_at),
    lastUsedAt: str(value.lastUsedAt || value.last_used_at),
  }
}

/**
 * List the caller's personal API keys from `/api/v1/me/keys` (backed by
 * `MAAS_API_URL`, independent of the legacy standalone `/management` flag).
 */
export async function fetchMyAccountKeys(signal?: AbortSignal): Promise<AccountKeysListResult> {
  try {
    const res = await fetch(gatewayUrl('api/v1/me/keys'), {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (res.status === 404 || res.status === 501 || res.status === 503) {
      return { status: 'unavailable' }
    }
    if (res.status === 401 || res.status === 403) {
      const text = await res.text().catch(() => '')
      return {
        status: 'forbidden',
        message: text.trim() || `Not authorized to manage personal API keys (HTTP ${res.status}).`,
      }
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return {
        status: 'error',
        message: text.trim() || `Could not load your API keys (HTTP ${res.status}).`,
      }
    }
    const body: unknown = await res.json()
    let raw: unknown[] | null = null
    if (Array.isArray(body)) {
      raw = body
    } else if (isRecord(body) && Array.isArray(body.data)) {
      raw = body.data
    } else if (isRecord(body) && Array.isArray(body.keys)) {
      raw = body.keys
    }
    if (raw === null) {
      return { status: 'error', message: 'Invalid personal API keys payload.' }
    }
    const keys: AccountKey[] = []
    for (const item of raw) {
      const parsed = parseAccountKey(item)
      if (!parsed) {
        return { status: 'error', message: 'Invalid personal API key entry.' }
      }
      keys.push(parsed)
    }
    keys.sort((a, b) => Date.parse(b.creationDate || '') - Date.parse(a.creationDate || ''))
    return { status: 'ok', keys }
  } catch (reason) {
    if (signal?.aborted) throw reason
    return {
      status: 'error',
      message: reason instanceof Error ? reason.message : 'Could not load your API keys.',
    }
  }
}

export interface AccountMutationSession {
  user?: string
  impersonating?: boolean
}

function assertDirectUserSession(session: AccountMutationSession | null | undefined): void {
  if (!session?.user) {
    throw new Error('An authenticated session is required to manage personal API keys.')
  }
  if (session.impersonating) {
    throw new Error('Personal API key mutations are disabled while viewing as another user.')
  }
}

/**
 * Mint a personal API key via `POST /api/v1/me/keys`.
 *
 * Mirrors `createKey` in `src/lib/keys.ts` and `sendJson` in `src/lib/admin.ts`:
 * same-origin cookie auth with `mode: 'same-origin'`, `credentials: 'same-origin'`,
 * and `Content-Type: application/json`. Browsers attach the forbidden `Origin`
 * and `Sec-Fetch-Site` headers automatically for server-side validation; this
 * gateway does not use a JS-supplied CSRF token header.
 */
export async function createMyAccountKey(
  name: string,
  expiresIn: string,
  session: AccountMutationSession | null | undefined,
): Promise<{ id: string; name: string; secret: string }> {
  assertDirectUserSession(session)
  const res = await fetch(gatewayUrl('api/v1/me/keys'), {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ name, expiresIn }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text.trim() || `Could not create API key (HTTP ${res.status}).`)
  }
  const body: unknown = await res.json()
  if (!isRecord(body)) {
    throw new Error('Invalid key creation response.')
  }
  const id = str(body.id).trim()
  if (!id) {
    throw new Error('Gateway did not return an ID for the new API key.')
  }
  const secret = str(body.key || body.token || body.secret)
  if (!secret) {
    throw new Error('Gateway did not return the new API key value.')
  }
  return {
    id,
    name: str(body.name) || name,
    secret,
  }
}

/**
 * Revoke a personal API key via `DELETE /api/v1/me/keys/:id`.
 *
 * Mirrors `revokeKey` in `src/lib/keys.ts` (`mode: 'same-origin'`,
 * `credentials: 'same-origin'`). Browsers attach `Origin` and `Sec-Fetch-Site`
 * automatically; this gateway does not use a JS-supplied CSRF token header.
 */
export async function revokeMyAccountKey(
  id: string,
  session: AccountMutationSession | null | undefined,
): Promise<void> {
  assertDirectUserSession(session)
  const trimmed = id.trim()
  if (!trimmed) throw new Error('Key ID is required.')
  const res = await fetch(gatewayUrl(`api/v1/me/keys/${encodeURIComponent(trimmed)}`), {
    method: 'DELETE',
    mode: 'same-origin',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text.trim() || `Could not revoke API key (HTTP ${res.status}).`)
  }
}

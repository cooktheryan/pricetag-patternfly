/**
 * Model routing data client (`/api/v1/admin/models`, `/api/v1/admin/providers`,
 * `/api/v1/admin/config`, and `/api/v1/admin/models/:name/weights`).
 */
import { gatewayUrl } from './gateway'

export interface ProviderRef {
  providerName: string
  targetModel: string
  apiFormat: string
  weight: number
}

export interface RoutingModel {
  name: string
  namespace: string
  provider: string
  targetModel: string
  endpoint: string
  providerRefs: ProviderRef[]
}

export interface RoutingProvider {
  name: string
  provider: string
  endpoint: string
  phase: string
  authType: string
  secretName: string
  hasCredentials: boolean
}

export interface PipelineProfile {
  name: string
  requestPlugins: string[]
  responsePlugins: string[]
}

export interface RoutingConfig {
  profiles: PipelineProfile[]
}

export interface RoutingSnapshot {
  models: RoutingModel[]
  providers: RoutingProvider[]
  config: RoutingConfig
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function strArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item !== '')
    : []
}

function parseWeight(value: unknown, providerName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error(`Invalid routing weight for provider "${providerName}".`)
  }
  return value
}

function parseProviderRefs(value: unknown, modelName: string): ProviderRef[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new Error(`Invalid providerRefs list for model "${modelName}".`)
  }
  const refs: ProviderRef[] = []
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new Error(`Malformed providerRef entry for model "${modelName}".`)
    }
    const providerName = str(entry.providerName).trim()
    if (!providerName) {
      throw new Error(`Missing providerName in providerRef for model "${modelName}".`)
    }
    refs.push({
      providerName,
      targetModel: str(entry.targetModel),
      apiFormat: str(entry.apiFormat),
      weight: parseWeight(entry.weight, providerName),
    })
  }
  return refs
}

function parseModels(value: unknown): RoutingModel[] {
  if (!Array.isArray(value)) throw new Error('Invalid routing models response.')
  return value.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new Error(`Malformed routing model entry at index ${idx}.`)
    }
    const name = str(entry.name).trim()
    if (!name) {
      throw new Error(`Missing model name at index ${idx}.`)
    }
    return {
      name,
      namespace: str(entry.namespace),
      provider: str(entry.provider),
      targetModel: str(entry.targetModel),
      endpoint: str(entry.endpoint),
      providerRefs: parseProviderRefs(entry.providerRefs, name),
    }
  })
}

function parseProviders(value: unknown): RoutingProvider[] {
  if (!Array.isArray(value)) throw new Error('Invalid routing providers response.')
  return value.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new Error(`Malformed routing provider entry at index ${idx}.`)
    }
    const name = str(entry.name).trim()
    if (!name) {
      throw new Error(`Missing provider name at index ${idx}.`)
    }
    return {
      name,
      provider: str(entry.provider),
      endpoint: str(entry.endpoint),
      phase: str(entry.phase),
      authType: str(entry.authType),
      secretName: str(entry.secretName),
      hasCredentials: entry.hasCredentials === true,
    }
  })
}

function parseConfig(value: unknown): RoutingConfig {
  if (!isRecord(value)) return { profiles: [] }
  const rawProfiles = Array.isArray(value.profiles) ? value.profiles : []
  return {
    profiles: rawProfiles
      .filter(isRecord)
      .map((p) => ({
        name: str(p.name),
        requestPlugins: strArray(p.requestPlugins),
        responsePlugins: strArray(p.responsePlugins),
      }))
      .filter((p) => p.name !== ''),
  }
}

async function fetchJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(gatewayUrl(path), {
    mode: 'same-origin',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${path}`)
  }
  return res.json()
}

export async function fetchRoutingModels(signal?: AbortSignal): Promise<RoutingModel[]> {
  return parseModels(await fetchJson('api/v1/admin/models', signal))
}

export async function fetchRoutingSnapshot(signal?: AbortSignal): Promise<RoutingSnapshot> {
  const [modelsRaw, providersRaw, configRaw] = await Promise.all([
    fetchJson('api/v1/admin/models', signal),
    fetchJson('api/v1/admin/providers', signal),
    fetchJson('api/v1/admin/config', signal),
  ])
  return {
    models: parseModels(modelsRaw),
    providers: parseProviders(providersRaw),
    config: parseConfig(configRaw),
  }
}

/**
 * Update provider traffic weights for a routed model.
 *
 * Mirrors `src/lib/admin.ts` (`sendJson`): strictly same-origin `fetch`
 * (`mode: 'same-origin'`, `credentials: 'same-origin'`, JSON content type).
 * The upstream gateway endpoint (`POST /api/v1/admin/models/:name/weights`)
 * enforces `RequirePartnerSuperAdmin` + `Origin`/`Sec-Fetch-Site` checks and
 * accepts only a JSON `Record<string, number>` weight map without server-side
 * ETag/`If-Match` or `resourceVersion` support (last-write-wins semantics).
 */
export async function updateModelWeights(
  modelName: string,
  weights: Record<string, number>,
  allowedProviders: readonly string[],
  session: { isSuperAdmin?: boolean } | null | undefined,
  signal?: AbortSignal,
): Promise<void> {
  if (!session?.isSuperAdmin) {
    throw new Error('Super-administrator privileges are required to update model weights.')
  }
  const trimmedName = modelName.trim()
  if (!trimmedName) {
    throw new Error('Model name is required to update weights.')
  }
  const allowed = new Set(allowedProviders)
  const entries = Object.entries(weights)
  if (entries.length === 0) {
    throw new Error('At least one provider weight must be specified.')
  }
  for (const [provider, weight] of entries) {
    if (!allowed.has(provider)) {
      throw new Error(`Provider "${provider}" is not configured on model "${trimmedName}".`)
    }
    if (!Number.isInteger(weight) || weight < 0 || weight > 100) {
      throw new Error(`Invalid weight for provider "${provider}".`)
    }
  }
  const res = await fetch(gatewayUrl(`api/v1/admin/models/${encodeURIComponent(trimmedName)}/weights`), {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(weights),
    signal,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text.trim() || `Could not update weights (HTTP ${res.status}).`)
  }
}

export function friendlyModelName(model: RoutingModel): string {
  if (model.providerRefs.length > 0 && model.providerRefs[0].targetModel) {
    return model.providerRefs[0].targetModel
  }
  return model.targetModel || model.name
}

export function primaryProviderName(model: RoutingModel): string {
  if (model.providerRefs.length > 0) {
    const active = model.providerRefs.find((ref) => ref.weight > 0)
    return (active ?? model.providerRefs[0]).providerName
  }
  return model.provider
}

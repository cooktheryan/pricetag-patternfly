import { createContext, useContext } from 'react'
import { gatewayUrl } from './gateway'

export interface AdminCapabilities {
  userKeys: boolean
  userQuota: boolean
  modelPricing: boolean
}

export type ManagedCapabilityKey = keyof AdminCapabilities

export interface AdminSection {
  id:
    | 'users'
    | 'user-keys'
    | 'safety-net'
    | 'user-quota'
    | 'model-pricing'
    | 'discounts'
    | 'restrictions'
  label: string
  managed?: ManagedCapabilityKey
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { id: 'users', label: 'Users' },
  { id: 'user-keys', label: 'User keys', managed: 'userKeys' },
  { id: 'safety-net', label: 'Safety Net' },
  { id: 'user-quota', label: 'User quota', managed: 'userQuota' },
  { id: 'model-pricing', label: 'Model pricing', managed: 'modelPricing' },
  { id: 'discounts', label: 'Discounts' },
  { id: 'restrictions', label: 'Model Restrictions' },
]

export type AdminSectionId = AdminSection['id']

export const DEFAULT_ADMIN_SECTION: AdminSectionId = 'users'

const ADMIN_SECTION_IDS = new Set<string>(ADMIN_SECTIONS.map((section) => section.id))

export function isAdminSectionId(value: string | undefined): value is AdminSectionId {
  return typeof value === 'string' && ADMIN_SECTION_IDS.has(value)
}

/** Normalize an optional `:section` param; returns `null` for unknown values. */
export function resolveAdminSection(section: string | undefined): AdminSectionId | null {
  if (section === undefined) return DEFAULT_ADMIN_SECTION
  return isAdminSectionId(section) ? section : null
}

/** True for `/admin` and single-segment `/admin/:section` paths matched by the router. */
export function isAdminPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (normalized === '/admin') return true
  if (!normalized.startsWith('/admin/')) return false
  const rest = normalized.slice('/admin/'.length)
  return rest.length > 0 && !rest.includes('/')
}

/** Map a location pathname to its active admin section, or `null` outside `/admin`. */
export function adminSectionFromPath(pathname: string): AdminSectionId | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (normalized === '/admin') return DEFAULT_ADMIN_SECTION
  if (!normalized.startsWith('/admin/')) return null
  const rest = normalized.slice('/admin/'.length)
  if (rest.includes('/')) return null
  return isAdminSectionId(rest) ? rest : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isAdminKeysPayload(body: unknown): boolean {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.data)
      ? body.data
      : isRecord(body) && Array.isArray(body.keys)
        ? body.keys
        : null
  return list !== null && list.every((entry) => isRecord(entry) && typeof entry.id === 'string')
}

function isBudgetsPayload(body: unknown): boolean {
  return (
    isRecord(body) &&
    Array.isArray(body.data) &&
    body.data.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.principal === 'string' &&
        typeof entry.monthly_usd === 'number',
    )
  )
}

function isPricesPayload(body: unknown): boolean {
  return (
    Array.isArray(body) &&
    body.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.Model === 'string' &&
        typeof entry.Provider === 'string',
    )
  )
}

async function probeEndpoint(
  path: string,
  validate: (body: unknown) => boolean,
  signal: AbortSignal,
): Promise<boolean> {
  const res = await fetch(gatewayUrl(path), {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (res.status >= 500 && res.status !== 501) {
    throw new Error(`HTTP ${res.status}`)
  }
  if (res.status !== 200 || res.redirected) return false
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('json')) return false
  const body: unknown = await res.json().catch(() => null)
  if (isRecord(body) && 'error' in body) return false
  return validate(body)
}

export async function probeAdminCapabilities(signal: AbortSignal): Promise<AdminCapabilities> {
  const [userKeys, userQuota, modelPricing] = await Promise.all([
    probeEndpoint('api/v1/admin/keys?limit=1&offset=0', isAdminKeysPayload, signal),
    probeEndpoint('api/v1/management/budgets?limit=1&offset=0&search=', isBudgetsPayload, signal),
    probeEndpoint('api/v1/management/prices', isPricesPayload, signal),
  ])
  return { userKeys, userQuota, modelPricing }
}

export function visibleAdminSections(capabilities: AdminCapabilities | null): AdminSection[] {
  return ADMIN_SECTIONS.filter((section) => {
    if (!section.managed) return true
    return capabilities !== null && capabilities[section.managed]
  })
}

export interface AdminSectionsState {
  sections: AdminSection[]
  probing: boolean
  probeFailed: boolean
  ensureProbed: () => void
  retry: () => void
}

export const AdminSectionsContext = createContext<AdminSectionsState>({
  sections: visibleAdminSections(null),
  probing: false,
  probeFailed: false,
  ensureProbed: () => undefined,
  retry: () => undefined,
})

export function useAdminSections(): AdminSectionsState {
  return useContext(AdminSectionsContext)
}

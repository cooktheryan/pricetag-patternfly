/**
 * Personal API keys panel for `/account?tab=keys`.
 *
 * Talks directly to the self-scoped `/api/v1/me/keys` endpoints (matching
 * legacy `account.html`), completely separate from the legacy standalone
 * `/management` route (`whoami.keyServiceEnabled`). Newly minted secrets stay
 * in a React ref (never React state, DOM text, or web storage) and are cleared
 * on unmount, pagehide, identity change, or timeout.
 */
import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Bullseye,
  Button,
  Card,
  CardBody,
  CardTitle,
  EmptyState,
  EmptyStateBody,
  Form,
  FormGroup,
  FormSelect,
  FormSelectOption,
  Label,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Spinner,
  TextInput,
} from '@patternfly/react-core'
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table'
import KeyIcon from '@patternfly/react-icons/dist/esm/icons/key-icon'
import { useSession } from '../lib/session'
import { checkSession, sameIdentity } from '../lib/keys'
import type { SessionIdentity } from '../lib/keys'
import {
  createMyAccountKey,
  fetchMyAccountKeys,
  revokeMyAccountKey,
} from '../lib/account'
import type { AccountKey } from '../lib/account'

const EXPIRY_OPTIONS = [
  { value: '30d', label: '30 days' },
  { value: '60d', label: '60 days' },
  { value: '90d', label: '90 days' },
  { value: '180d', label: '180 days' },
  { value: '365d', label: '1 year' },
]

const REVEAL_TTL_MS = 60_000

function formatDate(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return '—'
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function keyBadge(key: AccountKey, now: number): { label: string; color: 'green' | 'orange' | 'red' | 'grey' } {
  const status = key.status.toLowerCase()
  if (status === 'revoked') return { label: 'Revoked', color: 'grey' }
  if (status === 'expired') return { label: 'Expired', color: 'red' }
  if (key.expirationDate) {
    const exp = Date.parse(key.expirationDate)
    if (Number.isFinite(exp)) {
      if (exp <= now) return { label: 'Expired', color: 'red' }
      if (exp - now < 14 * 86_400_000) return { label: 'Expiring soon', color: 'orange' }
    }
  }
  return { label: 'Active', color: 'green' }
}

export function AccountKeysPanel() {
  const { who } = useSession()
  const identity = who?.user ?? ''
  const impersonating = who?.impersonating === true
  const realUser = who?.real_user ?? ''
  const sessionKey = `${identity}\0${impersonating}\0${realUser}`
  const sessionKeyRef = useRef(sessionKey)
  useEffect(() => {
    sessionKeyRef.current = sessionKey
  }, [sessionKey])

  const [reload, setReload] = useState(0)
  const requestKey = `${sessionKey}\0${reload}`
  const [listState, setListState] = useState<{
    key: string
    status: 'ok' | 'unavailable' | 'forbidden' | 'error'
    keys: AccountKey[]
    message?: string
  } | null>(null)

  const [now, setNow] = useState(() => Date.now())
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newExpiry, setNewExpiry] = useState('90d')
  const [creating, setCreating] = useState(false)
  const [actionError, setActionError] = useState('')
  const [revokeTarget, setRevokeTarget] = useState<AccountKey | null>(null)
  const [revoking, setRevoking] = useState(false)

  // Newly minted key secret stays in a ref only (never React state or DOM).
  // Clipboard clearing is explicit via "Clear clipboard" (matching KeysPage) so
  // dismissing or timing out never overwrites unrelated user clipboard contents.
  const secretRef = useRef<{
    secret: string
    name: string
    sessionKey: string
    identity: SessionIdentity
  } | null>(null)
  const [createdMeta, setCreatedMeta] = useState<{ name: string; sessionKey: string } | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const revealTimerRef = useRef<number | null>(null)

  const clearSecret = () => {
    secretRef.current = null
    setCreatedMeta(null)
    setCopyState('idle')
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current)
      revealTimerRef.current = null
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  // Discard any held secret and reset session-bound dialogs whenever the active
  // user identity changes or the page unloads/unmounts.
  useEffect(() => {
    clearSecret()
    setCreateOpen(false)
    setRevokeTarget(null)
    setActionError('')
    const onPageHide = () => clearSecret()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      clearSecret()
    }
  }, [sessionKey])

  useEffect(() => {
    if (!identity || impersonating) return
    const controller = new AbortController()
    void fetchMyAccountKeys(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (result.status === 'ok') {
          setListState({ key: requestKey, status: 'ok', keys: result.keys })
        } else if (result.status === 'unavailable') {
          setListState({ key: requestKey, status: 'unavailable', keys: [] })
        } else if (result.status === 'forbidden') {
          setListState({ key: requestKey, status: 'forbidden', keys: [], message: result.message })
        } else {
          setListState({ key: requestKey, status: 'error', keys: [], message: result.message })
        }
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setListState({
          key: requestKey,
          status: 'error',
          keys: [],
          message: reason instanceof Error ? reason.message : 'Could not load your API keys.',
        })
      })
    return () => controller.abort()
  }, [identity, impersonating, requestKey])

  if (impersonating) {
    return (
      <Alert
        variant="warning"
        isInline
        title="Personal key management is disabled while viewing as another user"
      >
        <p>
          Return to your administrator view before listing, creating, or revoking personal API keys.
        </p>
      </Alert>
    )
  }

  const current = listState?.key === requestKey ? listState : null
  const loading = Boolean(identity) && current === null

  if (loading) {
    return (
      <Bullseye>
        <Spinner size="lg" aria-label="Loading personal API keys" />
      </Bullseye>
    )
  }

  if (current?.status === 'unavailable') {
    return (
      <Alert variant="warning" isInline title="API key management is not configured on this gateway">
        <p>
          Self-service personal API keys are unavailable on this deployment. Contact your
          administrator if you need a key issued or rotated.
        </p>
      </Alert>
    )
  }

  if (current?.status === 'forbidden') {
    return (
      <Alert variant="warning" isInline title="API key access denied">
        <p>{current.message}</p>
      </Alert>
    )
  }

  if (current?.status === 'error') {
    return (
      <Alert variant="danger" isInline title="Could not load your API keys">
        <p>{current.message}</p>
        <Button variant="secondary" size="sm" onClick={() => setReload((n) => n + 1)}>
          Retry
        </Button>
      </Alert>
    )
  }

  const keys = current?.keys ?? []

  const onCreate = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed || trimmed.length > 64) {
      setActionError('Key name is required (1–64 characters).')
      return
    }
    const startingSession = sessionKey
    const startingIdentity: SessionIdentity = {
      user: identity,
      impersonating,
      real_user: realUser,
    }
    setCreating(true)
    setActionError('')
    try {
      const minted = await createMyAccountKey(trimmed, newExpiry, who)
      const check = await checkSession().catch(() => ({ status: 'unavailable' as const }))
      if (
        sessionKeyRef.current !== startingSession ||
        check.status !== 'ok' ||
        !sameIdentity(startingIdentity, check.identity)
      ) {
        clearSecret()
        setActionError('Your session changed while creating the key; the one-time secret was discarded.')
        return
      }
      clearSecret()
      secretRef.current = {
        secret: minted.secret,
        name: minted.name,
        sessionKey: startingSession,
        identity: startingIdentity,
      }
      setCreatedMeta({ name: minted.name, sessionKey: startingSession })
      revealTimerRef.current = window.setTimeout(() => clearSecret(), REVEAL_TTL_MS)
      setCreateOpen(false)
      setNewName('')
      setReload((n) => n + 1)
    } catch (reason: unknown) {
      setActionError(reason instanceof Error ? reason.message : 'Could not create API key.')
    } finally {
      setCreating(false)
    }
  }

  const onCopySecret = async () => {
    const held = secretRef.current
    if (!held || held.sessionKey !== sessionKeyRef.current) {
      clearSecret()
      return
    }
    const check = await checkSession().catch(() => ({ status: 'unavailable' as const }))
    if (
      secretRef.current !== held ||
      held.sessionKey !== sessionKeyRef.current ||
      check.status !== 'ok' ||
      !sameIdentity(held.identity, check.identity)
    ) {
      clearSecret()
      setActionError('Your session changed; the one-time key secret was discarded.')
      return
    }
    try {
      await navigator.clipboard.writeText(held.secret)
      setCopyState('copied')
    } catch {
      setCopyState('error')
    }
  }

  const onClearClipboard = async () => {
    try {
      await navigator.clipboard.writeText('')
      setCopyState('idle')
    } catch {
      setCopyState('error')
    }
  }

  const onRevoke = async () => {
    if (!revokeTarget) return
    setRevoking(true)
    setActionError('')
    try {
      await revokeMyAccountKey(revokeTarget.id, who)
      setRevokeTarget(null)
      setReload((n) => n + 1)
    } catch (reason: unknown) {
      setActionError(reason instanceof Error ? reason.message : 'Could not revoke API key.')
    } finally {
      setRevoking(false)
    }
  }

  return (
    <>
      <Alert variant="info" isInline title="Keys authenticate your AI tools with the gateway">
        <p>
          Newly created keys are available to copy only once—save them immediately in your password
          manager or approved secret store.
        </p>
      </Alert>

      {actionError && (
        <Alert variant="danger" isInline title="Key operation failed">
          <p>{actionError}</p>
        </Alert>
      )}

      {createdMeta && createdMeta.sessionKey === sessionKey && (
        <Alert
          variant="success"
          isInline
          title={`Created key "${createdMeta.name}" — copy it now (clears in 60s)`}
        >
          <p>
            For security, the key secret is kept out of the page DOM and cannot be retrieved after
            you dismiss or leave this page.
          </p>
          <div className="pf-account-actions" style={{ marginTop: '0.5rem' }}>
            <Button variant="primary" size="sm" onClick={() => void onCopySecret()}>
              {copyState === 'copied' ? 'Copied' : 'Copy key to clipboard'}
            </Button>
            {copyState === 'copied' && (
              <Button variant="secondary" size="sm" onClick={() => void onClearClipboard()}>
                Clear clipboard
              </Button>
            )}
            <Button variant="link" size="sm" onClick={clearSecret}>
              Dismiss
            </Button>
          </div>
          {copyState === 'error' && (
            <p className="pf-account-muted">
              Clipboard access was blocked by the browser. Allow clipboard permission and retry.
            </p>
          )}
        </Alert>
      )}

      <Card>
        <CardTitle>
          <div className="pf-account-header">
            <span>Personal API keys ({keys.length})</span>
            <div className="pf-account-actions">
              <Button variant="secondary" size="sm" onClick={() => setReload((n) => n + 1)}>
                Refresh
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setActionError('')
                  setCreateOpen(true)
                }}
              >
                Create key
              </Button>
            </div>
          </div>
        </CardTitle>
        <CardBody>
          {keys.length === 0 ? (
            <EmptyState titleText="No API keys yet" icon={KeyIcon} headingLevel="h2" variant="sm">
              <EmptyStateBody>
                Create a personal API key to authenticate your CLI, IDE, or agent with the gateway.
              </EmptyStateBody>
              <div className="pf-account-empty-actions">
                <Button variant="primary" onClick={() => setCreateOpen(true)}>
                  Create key
                </Button>
              </div>
            </EmptyState>
          ) : (
            <div className="pf-account-table-wrap">
              <Table aria-label="Personal API keys" variant="compact">
                <Thead>
                  <Tr>
                    <Th>Name</Th>
                    <Th>Group</Th>
                    <Th>Status</Th>
                    <Th>Created</Th>
                    <Th>Expires</Th>
                    <Th>Last used</Th>
                    <Th screenReaderText="Actions" />
                  </Tr>
                </Thead>
                <Tbody>
                  {keys.map((item) => {
                    const badge = keyBadge(item, now)
                    const canRevoke = badge.label === 'Active' || badge.label === 'Expiring soon'
                    return (
                      <Tr key={item.id}>
                        <Td>
                          <strong>{item.name || 'Unnamed key'}</strong>
                        </Td>
                        <Td>{item.group || '—'}</Td>
                        <Td>
                          <Label color={badge.color} isCompact>
                            {badge.label}
                          </Label>
                        </Td>
                        <Td>{formatDate(item.creationDate)}</Td>
                        <Td>{formatDate(item.expirationDate)}</Td>
                        <Td>{item.lastUsedAt ? formatDate(item.lastUsedAt) : 'Never'}</Td>
                        <Td isActionCell>
                          {canRevoke && (
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => {
                                setActionError('')
                                setRevokeTarget(item)
                              }}
                            >
                              Revoke
                            </Button>
                          )}
                        </Td>
                      </Tr>
                    )
                  })}
                </Tbody>
              </Table>
            </div>
          )}
        </CardBody>
      </Card>

      <Modal
        isOpen={createOpen}
        onClose={() => {
          if (!creating) setCreateOpen(false)
        }}
        variant="small"
        aria-labelledby="pf-account-create-key-title"
      >
        <ModalHeader title="Create API key" labelId="pf-account-create-key-title" />
        <ModalBody>
          <Form id="pf-account-create-key-form" onSubmit={(e) => void onCreate(e)}>
            <FormGroup label="Key name" isRequired fieldId="pf-account-key-name">
              <TextInput
                id="pf-account-key-name"
                value={newName}
                maxLength={64}
                isRequired
                placeholder="e.g. laptop-opencode"
                onChange={(_event, value) => setNewName(value)}
              />
            </FormGroup>
            <FormGroup label="Expiration" isRequired fieldId="pf-account-key-expiry">
              <FormSelect
                id="pf-account-key-expiry"
                value={newExpiry}
                onChange={(_event, value) => setNewExpiry(value)}
              >
                {EXPIRY_OPTIONS.map((opt) => (
                  <FormSelectOption key={opt.value} value={opt.value} label={opt.label} />
                ))}
              </FormSelect>
            </FormGroup>
          </Form>
        </ModalBody>
        <ModalFooter>
          <Button
            type="submit"
            form="pf-account-create-key-form"
            variant="primary"
            isLoading={creating}
            isDisabled={creating}
          >
            Create key
          </Button>
          <Button variant="link" isDisabled={creating} onClick={() => setCreateOpen(false)}>
            Cancel
          </Button>
        </ModalFooter>
      </Modal>

      <Modal
        isOpen={revokeTarget !== null}
        onClose={() => {
          if (!revoking) setRevokeTarget(null)
        }}
        variant="small"
        aria-labelledby="pf-account-revoke-key-title"
      >
        <ModalHeader title="Revoke API key" labelId="pf-account-revoke-key-title" />
        <ModalBody>
          <p>
            Revoke <strong>{revokeTarget?.name || revokeTarget?.id}</strong>? Tools using this key
            will stop working immediately. This cannot be undone.
          </p>
        </ModalBody>
        <ModalFooter>
          <Button
            variant="danger"
            isLoading={revoking}
            isDisabled={revoking}
            onClick={() => void onRevoke()}
          >
            Revoke
          </Button>
          <Button variant="link" isDisabled={revoking} onClick={() => setRevokeTarget(null)}>
            Cancel
          </Button>
        </ModalFooter>
      </Modal>
    </>
  )
}

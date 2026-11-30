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
  Label,
  PageSection,
  Spinner,
  TextInput,
  Title,
} from '@patternfly/react-core'
import TopologyIcon from '@patternfly/react-icons/dist/esm/icons/topology-icon'
import { PricingModal } from '../components/PricingModal'
import { useSession } from '../lib/session'
import {
  fetchRoutingModels,
  fetchRoutingSnapshot,
  friendlyModelName,
  primaryProviderName,
  updateModelWeights,
} from '../lib/routing'
import type { PipelineProfile, RoutingModel, RoutingSnapshot } from '../lib/routing'
import './routing.css'

function providerRefFor(model: RoutingModel | undefined, providerName: string) {
  return model?.providerRefs.find((ref) => ref.providerName === providerName)
}

function pipelineTitleSuffix(profiles: PipelineProfile[]): string {
  if (profiles.length === 1) return `— ${profiles[0].name}`
  if (profiles.length > 1) return `(${profiles.length} chains)`
  return ''
}

function modelSnapshotSignature(model: RoutingModel): string {
  return JSON.stringify({
    name: model.name,
    namespace: model.namespace,
    provider: model.provider,
    targetModel: model.targetModel,
    endpoint: model.endpoint,
    providerRefs: model.providerRefs.map((ref) => ({
      providerName: ref.providerName,
      targetModel: ref.targetModel,
      apiFormat: ref.apiFormat,
      weight: ref.weight,
    })),
  })
}

function providerCardClass(
  configured: boolean,
  weight: number,
  hasSelectedModel: boolean,
): string {
  if (configured && weight > 0) return 'pf-routing-provider-card is-active'
  if (configured) return 'pf-routing-provider-card is-disabled'
  if (hasSelectedModel) return 'pf-routing-provider-card is-unconfigured'
  return 'pf-routing-provider-card'
}

/**
 * Super-admin Model Routing console (`/routing`), matching the gateway's
 * 3-column Models → Inference Gateway Filter Pipeline → Providers view with
 * inline provider weight editing.
 */
export function RoutingPage() {
  const { who } = useSession()
  const [reload, setReload] = useState(0)
  const [pricingOpen, setPricingOpen] = useState(false)
  const [selectedName, setSelectedName] = useState('')
  const [editing, setEditing] = useState(false)
  const [draftWeights, setDraftWeights] = useState<Record<string, string>>({})
  const [editBaselineSignature, setEditBaselineSignature] = useState('')
  const [saving, setSaving] = useState(false)
  const saveGenRef = useRef(0)
  const saveAbortRef = useRef<AbortController | null>(null)
  const loadGenRef = useRef(0)
  const selectedNameRef = useRef('')
  const [notice, setNotice] = useState<{ variant: 'success' | 'danger'; title: string } | null>(
    null,
  )

  const [state, setState] = useState<{
    reload: number
    data?: RoutingSnapshot
    error?: string
  } | null>(null)

  useEffect(() => {
    selectedNameRef.current = selectedName
  }, [selectedName])

  useEffect(() => {
    return () => {
      saveAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const loadGen = ++loadGenRef.current
    void fetchRoutingSnapshot(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && loadGenRef.current === loadGen) {
          const prevName = selectedNameRef.current
          const nextName =
            prevName && data.models.some((m) => m.name === prevName)
              ? prevName
              : (data.models[0]?.name ?? '')
          setState({ reload, data })
          setEditing(false)
          setDraftWeights({})
          setEditBaselineSignature('')
          if (nextName !== prevName) {
            selectedNameRef.current = nextName
            setSelectedName(nextName)
          }
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted && loadGenRef.current === loadGen) {
          setState({
            reload,
            error: reason instanceof Error ? reason.message : 'Could not load model routing.',
          })
        }
      })
    return () => controller.abort()
  }, [reload])

  const loading = state?.reload !== reload
  const data = state?.data
  const error = state?.reload === reload ? state.error : ''

  const models = data?.models ?? []
  const providers = data?.providers ?? []
  const profiles = data?.config.profiles ?? []

  const selectedModel = models.find((m) => m.name === selectedName) ?? models[0]
  const selectionSynced = !selectedModel || selectedName === selectedModel.name

  const enterEdit = () => {
    if (!selectedModel || !selectionSynced || saving) return
    const next: Record<string, string> = {}
    for (const ref of selectedModel.providerRefs) {
      next[ref.providerName] = String(ref.weight)
    }
    setDraftWeights(next)
    setEditBaselineSignature(modelSnapshotSignature(selectedModel))
    setNotice(null)
    setEditing(true)
  }

  const cancelEdit = () => {
    setEditing(false)
    setDraftWeights({})
    setEditBaselineSignature('')
  }

  const saveWeights = async () => {
    if (!selectedModel || !selectionSynced) return
    if (modelSnapshotSignature(selectedModel) !== editBaselineSignature) {
      cancelEdit()
      setNotice({
        variant: 'danger',
        title: `Routing configuration for ${selectedModel.name} changed since you started editing. Reloaded latest configuration.`,
      })
      setReload((n) => n + 1)
      return
    }
    const parsedDraft: Record<string, number> = {}
    let changed = false
    for (const ref of selectedModel.providerRefs) {
      const trimmed = (draftWeights[ref.providerName] ?? '').trim()
      if (!/^\d+$/.test(trimmed)) {
        setNotice({
          variant: 'danger',
          title: `Weight for ${ref.providerName} must be an integer between 0 and 100.`,
        })
        return
      }
      const parsed = Number(trimmed)
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 100) {
        setNotice({
          variant: 'danger',
          title: `Weight for ${ref.providerName} must be an integer between 0 and 100.`,
        })
        return
      }
      parsedDraft[ref.providerName] = parsed
      if (parsed !== ref.weight) {
        changed = true
      }
    }
    if (!changed) {
      cancelEdit()
      return
    }
    const targetModelName = selectedModel.name
    saveAbortRef.current?.abort()
    const saveController = new AbortController()
    saveAbortRef.current = saveController
    const saveGen = ++saveGenRef.current
    setSaving(true)
    setNotice(null)
    try {
      // Best-effort stale-UI check before submitting; the upstream gateway
      // endpoint has no ETag/If-Match support and applies last-write-wins.
      const latestModels = await fetchRoutingModels(saveController.signal)
      if (saveController.signal.aborted || saveGenRef.current !== saveGen) return
      const latestModel = latestModels.find((m) => m.name === targetModelName)
      if (!latestModel || modelSnapshotSignature(latestModel) !== editBaselineSignature) {
        setEditing(false)
        setDraftWeights({})
        setEditBaselineSignature('')
        setNotice({
          variant: 'danger',
          title: `Routing configuration for ${targetModelName} changed since you started editing. Reloaded latest configuration.`,
        })
        setReload((n) => n + 1)
        return
      }
      const payload: Record<string, number> = {}
      for (const ref of latestModel.providerRefs) {
        payload[ref.providerName] = parsedDraft[ref.providerName] ?? ref.weight
      }
      await updateModelWeights(
        targetModelName,
        payload,
        latestModel.providerRefs.map((ref) => ref.providerName),
        who,
        saveController.signal,
      )
      if (saveController.signal.aborted || saveGenRef.current !== saveGen) return
      setEditing(false)
      setDraftWeights({})
      setEditBaselineSignature('')
      setNotice({ variant: 'success', title: `Updated provider weights for ${targetModelName}.` })
      setReload((n) => n + 1)
    } catch (reason: unknown) {
      if (saveController.signal.aborted || saveGenRef.current !== saveGen) return
      setNotice({
        variant: 'danger',
        title: reason instanceof Error ? reason.message : 'Failed to update provider weights.',
      })
    } finally {
      if (saveGenRef.current === saveGen) {
        setSaving(false)
      }
    }
  }

  const hasAnyConfig = models.length > 0 || providers.length > 0 || profiles.length > 0

  let routingContent: React.ReactNode = null
  if (loading && !data) {
    routingContent = (
      <Bullseye>
        <Spinner size="lg" aria-label="Loading model routing" />
      </Bullseye>
    )
  } else if (error && !data) {
    routingContent = null
  } else if (!hasAnyConfig) {
    routingContent = (
      <EmptyState titleText="No routing configuration reported" icon={TopologyIcon} headingLevel="h2">
        <EmptyStateBody>
          The gateway did not report any routed models, filter pipelines, or upstream providers.
        </EmptyStateBody>
      </EmptyState>
    )
  } else {
    routingContent = (
      <div className="pf-routing-grid">
            <section aria-label="Routed models">
              <div className="pf-routing-col-header">
                <span className="pf-routing-col-title">Models ({models.length})</span>
              </div>
              <div className="pf-routing-stack">
                {models.length === 0 ? (
                  <Card isCompact>
                    <CardBody>No routed models configured.</CardBody>
                  </Card>
                ) : (
                  models.map((model) => {
                    const isSelected = selectedModel?.name === model.name
                    const providerName = primaryProviderName(model)
                    return (
                      <button
                        key={model.name}
                        type="button"
                        aria-pressed={isSelected}
                        disabled={saving}
                        className={`pf-routing-model-card${isSelected ? ' is-selected' : ''}`}
                        onClick={() => {
                          if (saving) return
                          saveAbortRef.current?.abort()
                          saveGenRef.current += 1
                          selectedNameRef.current = model.name
                          setSelectedName(model.name)
                          setEditing(false)
                          setDraftWeights({})
                          setEditBaselineSignature('')
                          setNotice(null)
                        }}
                      >
                        <div className="pf-routing-model-top">
                          <span className="pf-routing-model-name">
                            {friendlyModelName(model)}
                          </span>
                          <Label color="blue" isCompact>
                            {model.providerRefs.length > 0 ? 'external' : model.provider || 'routed'}
                          </Label>
                        </div>
                        <div className="pf-routing-model-meta">
                          <code>{model.name}</code>
                          {providerName ? (
                            <>
                              {' '}
                              · via <strong>{providerName}</strong>
                            </>
                          ) : null}
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </section>

            <section aria-label="Inference gateway filter pipeline">
              <div className="pf-routing-col-header">
                <span className="pf-routing-col-title">Inference Gateway</span>
              </div>
              <Card>
                <CardTitle>
                  Filter Pipeline {pipelineTitleSuffix(profiles)}
                </CardTitle>
                <CardBody>
                  {profiles.length === 0 ? (
                    <p className="pf-routing-sub">No filter pipeline profiles reported.</p>
                  ) : (
                    profiles.map((profile) => (
                      <div key={profile.name} className="pf-routing-pipeline-section">
                        {profiles.length > 1 && (
                          <div className="pf-routing-pipeline-label">{profile.name}</div>
                        )}
                        {profile.requestPlugins.length > 0 && (
                          <>
                            <div className="pf-routing-pipeline-label">Request filters</div>
                            <ul className="pf-routing-plugin-list">
                              {profile.requestPlugins.map((plugin, idx) => (
                                <li
                                  key={`${profile.name}-req-${plugin}-${idx}`}
                                  className="pf-routing-plugin-item"
                                >
                                  <span className="pf-routing-plugin-dot" aria-hidden="true" />
                                  <span>{plugin}</span>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        {profile.responsePlugins.length > 0 && (
                          <div className="pf-routing-pipeline-section">
                            <div className="pf-routing-pipeline-label">Response filters</div>
                            <ul className="pf-routing-plugin-list">
                              {profile.responsePlugins.map((plugin, idx) => (
                                <li
                                  key={`${profile.name}-res-${plugin}-${idx}`}
                                  className="pf-routing-plugin-item"
                                >
                                  <span className="pf-routing-plugin-dot" aria-hidden="true" />
                                  <span>{plugin}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </CardBody>
              </Card>
            </section>

            <section aria-label="Upstream providers">
              <div className="pf-routing-col-header">
                <span className="pf-routing-col-title">Providers ({providers.length})</span>
                {selectedModel && selectedModel.providerRefs.length > 0 && (
                  <div className="pf-routing-actions">
                    {!editing ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        isDisabled={!selectionSynced || saving}
                        onClick={enterEdit}
                      >
                        Edit weights
                      </Button>
                    ) : (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          isLoading={saving}
                          isDisabled={saving}
                          onClick={() => void saveWeights()}
                        >
                          Save
                        </Button>
                        <Button variant="link" size="sm" isDisabled={saving} onClick={cancelEdit}>
                          Cancel
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="pf-routing-stack">
                {providers.length === 0 ? (
                  <Card isCompact>
                    <CardBody>No upstream providers reported.</CardBody>
                  </Card>
                ) : (
                  providers.map((provider) => {
                    const ref = providerRefFor(selectedModel, provider.name)
                    const configured = Boolean(ref)
                    const weight = ref?.weight ?? 0
                    const cardClass = providerCardClass(
                      configured,
                      weight,
                      Boolean(selectedModel),
                    )

                    return (
                      <Card key={provider.name} isCompact className={cardClass}>
                        <CardBody>
                          <div className="pf-routing-model-top">
                            <span className="pf-routing-model-name">
                              {provider.provider || provider.name}
                            </span>
                            {provider.phase && (
                              <Label
                                color={provider.phase === 'Ready' ? 'green' : 'orange'}
                                isCompact
                              >
                                {provider.phase}
                              </Label>
                            )}
                          </div>
                          {provider.endpoint && (
                            <div className="pf-routing-model-meta">
                              <code>{provider.endpoint}</code>
                            </div>
                          )}
                          <div className="pf-routing-provider-tags">
                            {provider.authType && (
                              <Label color="blue" isCompact>
                                {provider.authType}
                              </Label>
                            )}
                            <Label color={provider.hasCredentials ? 'green' : 'red'} isCompact>
                              {provider.hasCredentials ? 'Key ready' : 'No key'}
                            </Label>
                          </div>
                          {selectedModel && (
                            <div className="pf-routing-weight-row">
                              {!configured ? (
                                <Label color="grey" isCompact>
                                  Not configured for {selectedModel.name}
                                </Label>
                              ) : editing ? (
                                <>
                                  <span className="pf-routing-model-meta">Weight:</span>
                                  <TextInput
                                    type="number"
                                    min={0}
                                    max={100}
                                    aria-label={`Weight for ${provider.name}`}
                                    className="pf-routing-weight-input"
                                    value={draftWeights[provider.name] ?? String(weight)}
                                    onChange={(_event, value) =>
                                      setDraftWeights((prev) => ({
                                        ...prev,
                                        [provider.name]: value,
                                      }))
                                    }
                                  />
                                </>
                              ) : (
                                <Label color={weight > 0 ? 'green' : 'orange'} isCompact>
                                  {weight > 0 ? `Weight: ${weight}` : 'Disabled (0)'}
                                </Label>
                              )}
                            </div>
                          )}
                        </CardBody>
                      </Card>
                    )
                  })
                )}
              </div>
            </section>
          </div>
    )
  }

  return (
    <PageSection>
      <div className="pf-routing-page">
        <header className="pf-routing-header">
          <div>
            <Title headingLevel="h1" size="2xl">
              Model Routing
            </Title>
            <p className="pf-routing-sub">
              Routed models, inference gateway filter pipeline, and upstream provider traffic weights.
            </p>
          </div>
          <div className="pf-routing-actions">
            <Button variant="secondary" onClick={() => setPricingOpen(true)}>
              Pricing
            </Button>
            <Button
              variant="secondary"
              isDisabled={loading || saving}
              onClick={() => {
                setNotice(null)
                setReload((n) => n + 1)
              }}
            >
              Refresh
            </Button>
          </div>
        </header>

        {error && (
          <Alert variant="danger" isInline title="Could not load routing configuration">
            <p>{error}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setNotice(null)
                setReload((n) => n + 1)
              }}
            >
              Retry
            </Button>
          </Alert>
        )}

        {notice && <Alert variant={notice.variant} isInline title={notice.title} />}

        {routingContent}

        <PricingModal isOpen={pricingOpen} onClose={() => setPricingOpen(false)} />
      </div>
    </PageSection>
  )
}

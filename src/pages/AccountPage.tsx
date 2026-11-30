import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  Alert,
  Bullseye,
  Button,
  Card,
  CardBody,
  CardTitle,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  EmptyState,
  EmptyStateBody,
  Form,
  Label,
  PageSection,
  Progress,
  ProgressMeasureLocation,
  ProgressVariant,
  Spinner,
  Tab,
  Tabs,
  Title,
  ToggleGroup,
  ToggleGroupItem,
} from '@patternfly/react-core'
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table'
import KeyIcon from '@patternfly/react-icons/dist/esm/icons/key-icon'
import RocketIcon from '@patternfly/react-icons/dist/esm/icons/rocket-icon'
import { useSession } from '../lib/session'
import type { Quota } from '../lib/session'
import { impersonateAction } from '../lib/sessionChange'
import {
  fetchAccountUsage,
  fetchAvailableModels,
} from '../lib/account'
import type {
  AccountRange,
  AccountUsageData,
  AvailableModel,
} from '../lib/account'
import {
  fmtC,
  fmtN,
  friendlyClient,
  qfmt,
  statusCell,
  timeAgo,
} from '../lib/dashboard'
import { PricingModal } from '../components/PricingModal'
import { AccountKeysPanel } from '../components/AccountKeysPanel'
import './account.css'

type AccountTab = 'usage' | 'keys' | 'setup'

const RANGES: { id: AccountRange; label: string }[] = [
  { id: '24h', label: '24h' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'mtd', label: 'MTD' },
  { id: '90d', label: '90d' },
  { id: '365d', label: '12m' },
]

function parseTab(raw: string | null): AccountTab {
  if (raw === 'keys' || raw === 'setup') return raw
  return 'usage'
}

function formatResetDate(iso?: string): string {
  if (!iso) return ''
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return ''
  return new Date(parsed).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

function formatRate(value: number): string {
  return `$${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}`
}

function BudgetCard({ quota }: { quota?: Quota }) {
  if (!quota) {
    return (
      <Card isCompact>
        <CardBody>
          <div className="pf-account-kpi-label">Monthly budget</div>
          <div className="pf-account-kpi-value">—</div>
          <div className="pf-account-kpi-note">No monthly limit configured</div>
        </CardBody>
      </Card>
    )
  }

  if (quota.exempt) {
    return (
      <Card isCompact>
        <CardBody>
          <div className="pf-account-kpi-label">Monthly budget</div>
          <div className="pf-account-kpi-value">Exempt</div>
          <div className="pf-account-kpi-note">
            {qfmt(quota.spent_usd)} spent this month
            {quota.month ? ` (${quota.month})` : ''}
          </div>
        </CardBody>
      </Card>
    )
  }

  const pct =
    quota.limit_usd > 0
      ? Math.min(100, Math.round((quota.spent_usd / quota.limit_usd) * 100))
      : 0
  const remainingUsd = Math.max(0, quota.limit_usd - quota.spent_usd)
  const variant =
    pct >= 100
      ? ProgressVariant.danger
      : pct >= 80
        ? ProgressVariant.warning
        : undefined
  const resetLabel = formatResetDate(quota.month_ends)

  return (
    <Card isCompact>
      <CardBody>
        <div className="pf-account-kpi-label">Monthly budget</div>
        <div className="pf-account-kpi-value">
          {qfmt(quota.spent_usd)} / {qfmt(quota.limit_usd)}
        </div>
        <div className="pf-account-budget-progress">
          <Progress
            value={pct}
            aria-label="Monthly budget used"
            measureLocation={ProgressMeasureLocation.none}
            variant={variant}
            size="sm"
          />
        </div>
        <div className="pf-account-kpi-note">
          {qfmt(remainingUsd)} remaining
          {quota.token_limit ? ` · ${fmtN(quota.token_limit)} token cap` : ''}
          {resetLabel ? ` · resets ${resetLabel}` : ''}
        </div>
      </CardBody>
    </Card>
  )
}

/**
 * Personal account workspace (`/account`) — the default home for regular users
 * and accessible to all signed-in roles. Combines personal usage & monthly
 * quota, self-service API keys, model pricing, and quick-start guidance.
 */
export function AccountPage() {
  const { who } = useSession()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = parseTab(searchParams.get('tab'))
  const [range, setRange] = useState<AccountRange>('mtd')
  const [reload, setReload] = useState(0)
  const [pricingOpen, setPricingOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const sessionKey = `${who?.user ?? ''}\0${who?.impersonating === true}\0${who?.real_user ?? ''}`
  const requestKey = `${sessionKey}\0${range}\0${reload}`

  const [usageState, setUsageState] = useState<{
    key: string
    status: 'ok' | 'unavailable' | 'forbidden' | 'error'
    data?: AccountUsageData
    httpStatus?: number
    error?: string
  } | null>(null)

  const [catalogReload, setCatalogReload] = useState(0)
  const catalogKey = `${sessionKey}\0${catalogReload}`
  const [catalogState, setCatalogState] = useState<{
    key: string
    models: AvailableModel[]
    error?: string
  } | null>(null)

  useEffect(() => {
    if (activeTab !== 'usage' || !who?.user) return
    const controller = new AbortController()
    void fetchAccountUsage(range, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (result.status === 'unavailable') {
          setUsageState({ key: requestKey, status: 'unavailable' })
        } else if (result.status === 'forbidden') {
          setUsageState({ key: requestKey, status: 'forbidden', httpStatus: result.httpStatus })
        } else {
          setUsageState({ key: requestKey, status: 'ok', data: result.data })
        }
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setUsageState({
          key: requestKey,
          status: 'error',
          error: reason instanceof Error ? reason.message : 'Could not load personal usage.',
        })
      })
    return () => controller.abort()
  }, [activeTab, who?.user, range, requestKey])

  useEffect(() => {
    if (activeTab !== 'setup' || !who?.user) return
    const controller = new AbortController()
    void fetchAvailableModels(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (result.status === 'ok') {
          setCatalogState({ key: catalogKey, models: result.models })
        } else {
          setCatalogState({ key: catalogKey, models: [], error: result.message })
        }
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setCatalogState({
          key: catalogKey,
          models: [],
          error: reason instanceof Error ? reason.message : 'Could not load model catalog.',
        })
      })
    return () => controller.abort()
  }, [activeTab, who?.user, catalogKey])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const currentUsage = usageState?.key === requestKey ? usageState : null
  const isLoadingUsage = activeTab === 'usage' && Boolean(who?.user) && currentUsage === null
  const usageData = currentUsage?.status === 'ok' ? currentUsage.data : undefined
  const usageUnavailable = currentUsage?.status === 'unavailable'
  const usageForbidden = currentUsage?.status === 'forbidden' ? currentUsage.httpStatus : undefined
  const usageError = currentUsage?.status === 'error' ? currentUsage.error : ''
  const isLoadingCatalog =
    activeTab === 'setup' && Boolean(who?.user) && catalogState?.key !== catalogKey
  const availableModels = useMemo(
    () => (catalogState?.key === catalogKey ? catalogState.models : []),
    [catalogState, catalogKey],
  )
  const catalogError = catalogState?.key === catalogKey ? catalogState.error : undefined

  const hostedModels = useMemo(
    () => availableModels.filter((m) => m.hosted),
    [availableModels],
  )
  const vendorModels = useMemo(
    () => availableModels.filter((m) => !m.hosted),
    [availableModels],
  )

  // Prefer self-scoped summary quota; fall back to /whoami quota only when not
  // impersonating and the summary request has not failed or been denied.
  const canUseSessionQuota = !who?.impersonating && !usageForbidden && !usageError
  const quota = usageData?.quota ?? (canUseSessionQuota ? who?.quota : undefined)
  const overview = usageData?.overview
  const modelRows = usageData?.models ?? []
  const recentRows = usageData?.recent ?? []
  const totalModelCost = modelRows.reduce((sum, row) => sum + row.cost_usd, 0)
  const sampleModel = hostedModels[0]?.model || vendorModels[0]?.model || '<model-id>'

  const selectTab = (next: AccountTab) => {
    const params = new URLSearchParams(searchParams)
    if (next === 'usage') {
      params.delete('tab')
    } else {
      params.set('tab', next)
    }
    setSearchParams(params, { replace: true })
  }

  return (
    <PageSection>
      <div className="pf-account-page">
        <header className="pf-account-header">
          <div>
            <Title headingLevel="h1" size="2xl">
              My account
            </Title>
            <div className="pf-account-identity">
              {who?.display_name && <strong>{who.display_name}</strong>}
              {who?.user && <span>{who.user}</span>}
              {who?.groups.map((group) => (
                <Label key={group} color="blue" isCompact>
                  {group}
                </Label>
              ))}
            </div>
          </div>
          <div className="pf-account-actions">
            <Button variant="secondary" onClick={() => setPricingOpen(true)}>
              Pricing
            </Button>
            {activeTab === 'usage' && (
              <Button
                variant="secondary"
                isDisabled={isLoadingUsage}
                onClick={() => setReload((n) => n + 1)}
              >
                Refresh
              </Button>
            )}
          </div>
        </header>

        {who?.impersonating && (
          <Alert
            variant="warning"
            isInline
            title={`Viewing account as ${who.display_name || who.user} (read-only)`}
          >
            <p>Personal key mutations are disabled while impersonating another user.</p>
            <Form
              method="post"
              action={impersonateAction()}
              className="pf-account-impersonation-form"
            >
              <Button type="submit" variant="secondary" size="sm">
                Return to administrator view
              </Button>
            </Form>
          </Alert>
        )}

        <Tabs
          activeKey={activeTab}
          onSelect={(_event, key) => selectTab(parseTab(String(key)))}
          aria-label="Account sections"
        >
          <Tab eventKey="usage" title="My usage">
            <div className="pf-account-tab-body">
              <div className="pf-account-range-bar">
                <p className="pf-account-muted">
                  Personal usage recorded by this PriceTag deployment for your account.
                </p>
                <ToggleGroup aria-label="Usage time range">
                  {RANGES.map((option) => (
                    <ToggleGroupItem
                      key={option.id}
                      text={option.label}
                      buttonId={`account-range-${option.id}`}
                      isSelected={range === option.id}
                      onChange={() => setRange(option.id)}
                    />
                  ))}
                </ToggleGroup>
              </div>

              {usageForbidden && (
                <Alert
                  variant="warning"
                  isInline
                  title={`Personal usage access denied (HTTP ${usageForbidden})`}
                >
                  <p>
                    Your current session is not authorized to read personal usage history. Sign out
                    and sign back in, or contact your administrator.
                  </p>
                </Alert>
              )}

              {usageError && (
                <Alert variant="danger" isInline title="Could not load personal usage">
                  <p>{usageError}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setReload((n) => n + 1)}
                  >
                    Retry
                  </Button>
                </Alert>
              )}

              {usageUnavailable && (
                <Alert
                  variant="info"
                  isInline
                  title="Personal usage history is not enabled on this gateway"
                >
                  <p>
                    Your current monthly quota and available models are shown below. Use the{' '}
                    <strong>API keys</strong> and <strong>Quick start</strong> tabs to manage keys
                    and view supported models.
                  </p>
                </Alert>
              )}

              {isLoadingUsage && !usageData ? (
                <Bullseye>
                  <Spinner size="lg" aria-label="Loading personal usage" />
                </Bullseye>
              ) : (
                <>
                  <div className="pf-account-kpis">
                    <Card isCompact>
                      <CardBody>
                        <div className="pf-account-kpi-label">My spend</div>
                        <div className="pf-account-kpi-value">
                          {overview ? fmtC(overview.total_cost_usd) : '—'}
                        </div>
                        <div className="pf-account-kpi-note">
                          {overview?.saved_usd && overview.saved_usd > 0
                            ? `${fmtC(overview.saved_usd)} saved on hosted models`
                            : 'Hosted models run at $0'}
                        </div>
                      </CardBody>
                    </Card>

                    <Card isCompact>
                      <CardBody>
                        <div className="pf-account-kpi-label">Requests</div>
                        <div className="pf-account-kpi-value">
                          {overview ? fmtN(overview.total_requests) : '—'}
                        </div>
                        <div className="pf-account-kpi-note">In selected period</div>
                      </CardBody>
                    </Card>

                    <Card isCompact>
                      <CardBody>
                        <div className="pf-account-kpi-label">Tokens</div>
                        <div className="pf-account-kpi-value">
                          {overview ? fmtN(overview.total_tokens) : '—'}
                        </div>
                        <div className="pf-account-kpi-note">
                          {overview
                            ? `${fmtN(overview.total_prompt_tokens)} in · ${fmtN(overview.total_completion_tokens)} out`
                            : 'Prompt + completion'}
                        </div>
                      </CardBody>
                    </Card>

                    <BudgetCard quota={quota} />
                  </div>

                  {quota?.denials_this_month ? (
                    <Alert
                      variant="warning"
                      isInline
                      title={`${quota.denials_this_month} request${quota.denials_this_month === 1 ? '' : 's'} blocked by budget limits this month`}
                    >
                      <p>
                        Contact your administrator if you need a monthly quota adjustment, or switch
                        to one of the hosted models below.
                      </p>
                    </Alert>
                  ) : null}

                  {quota?.over_limit_models && quota.over_limit_models.length > 0 && (
                    <Alert
                      variant="info"
                      isInline
                      title="Hosted models stay available even if you reach your monthly budget"
                    >
                      <p>
                        Hosted models are served by this deployment at $0 and remain accessible if
                        vendor spend reaches your monthly limit:
                      </p>
                      <div className="pf-account-model-pills">
                        {quota.over_limit_models.map((model) => (
                          <Label key={model} color="green" isCompact>
                            {model}
                          </Label>
                        ))}
                      </div>
                    </Alert>
                  )}

                  {usageData && (
                    <>
                      <Card>
                        <CardTitle>Usage by model</CardTitle>
                        <CardBody>
                          {usageData?.modelsError ? (
                            <Alert variant="warning" isInline title="Could not load usage by model">
                              <p>{usageData.modelsError}</p>
                            </Alert>
                          ) : usageData?.modelsUnavailable ? (
                            <p className="pf-account-muted">
                              Per-model usage breakdown is not enabled on this gateway.
                            </p>
                          ) : modelRows.length === 0 ? (
                            <EmptyState
                              titleText="No usage recorded in this period"
                              icon={RocketIcon}
                              headingLevel="h2"
                              variant="sm"
                            >
                              <EmptyStateBody>
                                Make a request through the gateway with your API key to see spend,
                                token counts, and model breakdown here.
                              </EmptyStateBody>
                              <div className="pf-account-empty-actions">
                                <Button variant="primary" onClick={() => selectTab('keys')}>
                                  Manage API keys
                                </Button>
                                <Button variant="secondary" onClick={() => selectTab('setup')}>
                                  View quick start
                                </Button>
                                <Button variant="link" onClick={() => setPricingOpen(true)}>
                                  View model pricing
                                </Button>
                              </div>
                            </EmptyState>
                          ) : (
                            <div className="pf-account-table-wrap">
                              <Table aria-label="Usage by model" variant="compact">
                                <Thead>
                                  <Tr>
                                    <Th>Model</Th>
                                    <Th>Type</Th>
                                    <Th className="pf-account-num">Requests</Th>
                                    <Th className="pf-account-num">Tokens</Th>
                                    <Th className="pf-account-num">Spend</Th>
                                    <Th className="pf-account-num">Share</Th>
                                  </Tr>
                                </Thead>
                                <Tbody>
                                  {modelRows.map((row, idx) => {
                                    const share =
                                      totalModelCost > 0
                                        ? `${Math.round((row.cost_usd / totalModelCost) * 100)}%`
                                        : '—'
                                    return (
                                      <Tr key={`${row.provider}\0${row.model}\0${idx}`}>
                                        <Td>{row.model}</Td>
                                        <Td>
                                          <Label color={row.hosted ? 'green' : 'orange'} isCompact>
                                            {row.hosted ? 'Hosted' : 'Vendor'}
                                          </Label>
                                        </Td>
                                        <Td className="pf-account-num">{fmtN(row.requests)}</Td>
                                        <Td className="pf-account-num">{fmtN(row.total_tokens)}</Td>
                                        <Td className="pf-account-num">{fmtC(row.cost_usd)}</Td>
                                        <Td className="pf-account-num">{share}</Td>
                                      </Tr>
                                    )
                                  })}
                                </Tbody>
                              </Table>
                            </div>
                          )}
                        </CardBody>
                      </Card>

                      <Card>
                        <CardTitle>Recent activity (last 20 requests)</CardTitle>
                        <CardBody>
                          {usageData?.recentError ? (
                            <Alert variant="warning" isInline title="Could not load recent activity">
                              <p>{usageData.recentError}</p>
                            </Alert>
                          ) : usageData?.recentUnavailable ? (
                            <p className="pf-account-muted">
                              Recent request history is not enabled on this gateway.
                            </p>
                          ) : recentRows.length === 0 ? (
                            <p className="pf-account-muted">
                              No recent gateway requests recorded for your account yet.
                            </p>
                          ) : (
                            <div className="pf-account-table-wrap">
                              <Table aria-label="Recent activity" variant="compact">
                                <Thead>
                                  <Tr>
                                    <Th>Time</Th>
                                    <Th>Model</Th>
                                    <Th>Client</Th>
                                    <Th>Status</Th>
                                    <Th className="pf-account-num">Input</Th>
                                    <Th className="pf-account-num">Output</Th>
                                    <Th className="pf-account-num">Cached</Th>
                                    <Th className="pf-account-num">Total</Th>
                                    <Th className="pf-account-num">Cost</Th>
                                  </Tr>
                                </Thead>
                                <Tbody>
                                  {recentRows.map((row, index) => {
                                    const status = statusCell(row.status_code)
                                    const client = friendlyClient(row.user_agent) || '—'
                                    return (
                                      <Tr key={`${row.timestamp}-${row.model}-${index}`}>
                                        <Td title={row.timestamp}>{timeAgo(row.timestamp, now)}</Td>
                                        <Td>{row.model || '—'}</Td>
                                        <Td>{client}</Td>
                                        <Td title={status.title}>
                                          <Label
                                            color={
                                              status.tone === 'ok'
                                                ? 'green'
                                                : status.tone === 'error'
                                                  ? 'red'
                                                  : 'grey'
                                            }
                                            isCompact
                                          >
                                            {status.text}
                                          </Label>
                                        </Td>
                                        <Td className="pf-account-num">
                                          {fmtN(row.prompt_tokens)}
                                        </Td>
                                        <Td className="pf-account-num">
                                          {fmtN(row.completion_tokens)}
                                        </Td>
                                        <Td className="pf-account-num">
                                          {fmtN(row.cached_input_tokens)}
                                        </Td>
                                        <Td className="pf-account-num">
                                          {fmtN(row.total_tokens)}
                                        </Td>
                                        <Td className="pf-account-num">{fmtC(row.cost_usd)}</Td>
                                      </Tr>
                                    )
                                  })}
                                </Tbody>
                              </Table>
                            </div>
                          )}
                        </CardBody>
                      </Card>
                    </>
                  )}
                </>
              )}
            </div>
          </Tab>

          <Tab eventKey="keys" title="API keys">
            <div className="pf-account-tab-body">
              <AccountKeysPanel />
            </div>
          </Tab>

          <Tab eventKey="setup" title="Quick start">
            <div className="pf-account-tab-body">
              <div className="pf-account-setup-grid">
                <Card>
                  <CardTitle>How to start using your key</CardTitle>
                  <CardBody>
                    <ol className="pf-account-steps">
                      <li>
                        Open the{' '}
                        <Button variant="link" isInline onClick={() => selectTab('keys')}>
                          API keys
                        </Button>{' '}
                        tab to inspect your active keys or create a new one for each device/tool.
                      </li>
                      <li>
                        Configure your OpenAI-compatible client (for example OpenCode, Codex, or{' '}
                        <code>curl</code>) with your deployment&apos;s gateway URL and{' '}
                        <code>Authorization: Bearer &lt;your-api-key&gt;</code>.
                      </li>
                      <li>
                        Choose a hosted model for $0 spend or a vendor model billed against your
                        monthly budget, then return to{' '}
                        <Button variant="link" isInline onClick={() => selectTab('usage')}>
                          My usage
                        </Button>{' '}
                        to track spend and tokens.
                      </li>
                    </ol>
                    <pre className="pf-account-code">{`curl "$GATEWAY_URL/v1/chat/completions" \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${sampleModel}",
    "messages": [{"role": "user", "content": "Hello"}]
  }'`}</pre>
                  </CardBody>
                </Card>

                <Card>
                  <CardTitle>Your account &amp; limits</CardTitle>
                  <CardBody>
                    <DescriptionList isHorizontal isCompact>
                      <DescriptionListGroup>
                        <DescriptionListTerm>Account</DescriptionListTerm>
                        <DescriptionListDescription>{who?.user || '—'}</DescriptionListDescription>
                      </DescriptionListGroup>
                      <DescriptionListGroup>
                        <DescriptionListTerm>Groups</DescriptionListTerm>
                        <DescriptionListDescription>
                          {who?.groups.length ? who.groups.join(', ') : 'None'}
                        </DescriptionListDescription>
                      </DescriptionListGroup>
                      <DescriptionListGroup>
                        <DescriptionListTerm>Monthly budget</DescriptionListTerm>
                        <DescriptionListDescription>
                          {quota
                            ? quota.exempt
                              ? 'Exempt'
                              : `${qfmt(quota.spent_usd)} used of ${qfmt(quota.limit_usd)}`
                            : 'No limit configured'}
                        </DescriptionListDescription>
                      </DescriptionListGroup>
                      {quota?.token_limit ? (
                        <DescriptionListGroup>
                          <DescriptionListTerm>Monthly token cap</DescriptionListTerm>
                          <DescriptionListDescription>
                            {fmtN(quota.token_limit)} tokens
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                      ) : null}
                      {quota?.month_ends ? (
                        <DescriptionListGroup>
                          <DescriptionListTerm>Next reset</DescriptionListTerm>
                          <DescriptionListDescription>
                            {formatResetDate(quota.month_ends)} (UTC)
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                      ) : null}
                    </DescriptionList>
                  </CardBody>
                </Card>
              </div>

              <Card>
                <CardTitle>Configured models &amp; rates</CardTitle>
                <CardBody>
                  {isLoadingCatalog ? (
                    <Bullseye>
                      <Spinner size="md" aria-label="Loading model catalog" />
                    </Bullseye>
                  ) : catalogError ? (
                    <Alert variant="warning" isInline title="Could not load model catalog">
                      <p>{catalogError}</p>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setCatalogReload((n) => n + 1)}
                      >
                        Retry
                      </Button>
                    </Alert>
                  ) : availableModels.length === 0 ? (
                    <EmptyState
                      titleText="Model list unavailable"
                      icon={KeyIcon}
                      headingLevel="h2"
                      variant="sm"
                    >
                      <EmptyStateBody>
                        Open the Pricing dialog to check current model rates, or ask your
                        administrator for enabled model IDs.
                      </EmptyStateBody>
                      <div className="pf-account-empty-actions">
                        <Button variant="secondary" onClick={() => setPricingOpen(true)}>
                          Open Pricing
                        </Button>
                      </div>
                    </EmptyState>
                  ) : (
                    <div className="pf-account-table-wrap">
                      <Table aria-label="Available models" variant="compact">
                        <Thead>
                          <Tr>
                            <Th>Model ID</Th>
                            <Th>Provider</Th>
                            <Th>Billing</Th>
                            <Th className="pf-account-num">Input / 1M</Th>
                            <Th className="pf-account-num">Output / 1M</Th>
                          </Tr>
                        </Thead>
                        <Tbody>
                          {availableModels.map((item, idx) => (
                            <Tr key={`${item.provider}\0${item.model}\0${idx}`}>
                              <Td>
                                <code>{item.model}</code>
                              </Td>
                              <Td>{item.provider || '—'}</Td>
                              <Td>
                                <Label color={item.hosted ? 'green' : 'orange'} isCompact>
                                  {item.hosted ? 'Hosted ($0)' : 'Vendor'}
                                </Label>
                              </Td>
                              <Td className="pf-account-num">
                                {formatRate(item.inputCostPerMtok)}
                              </Td>
                              <Td className="pf-account-num">
                                {formatRate(item.outputCostPerMtok)}
                              </Td>
                            </Tr>
                          ))}
                        </Tbody>
                      </Table>
                    </div>
                  )}
                </CardBody>
              </Card>
            </div>
          </Tab>
        </Tabs>

        <PricingModal isOpen={pricingOpen} onClose={() => setPricingOpen(false)} />
      </div>
    </PageSection>
  )
}

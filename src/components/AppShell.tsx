import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import {
  ActionList,
  ActionListItem,
  Avatar,
  Button,
  Dropdown,
  DropdownItem,
  DropdownList,
  Form,
  Masthead,
  MastheadBrand,
  MastheadContent,
  MastheadMain,
  MastheadToggle,
  MenuToggle,
  Modal,
  ModalFooter,
  Nav,
  NavExpandable,
  NavItem,
  NavList,
  Page,
  PageSidebar,
  PageSidebarBody,
  PageToggleButton,
  Toolbar,
  ToolbarContent,
  ToolbarGroup,
  ToolbarItem,
} from '@patternfly/react-core'
import BarsIcon from '@patternfly/react-icons/dist/esm/icons/bars-icon'
import CaretDownIcon from '@patternfly/react-icons/dist/esm/icons/caret-down-icon'
import { Brand } from './Brand'
import { Clock } from './Clock'
import { SettingsMenu } from './SettingsMenu'
import { homePathFor, useSession } from '../lib/session'
import { gatewayUrl } from '../lib/gateway'
import { adminSectionFromPath, isAdminPath, useAdminSections } from '../lib/adminSections'

interface NavEntry {
  to: string
  label: string
  /** Visibility predicates, mirroring the legacy server-side gating. */
  requiresAdmin?: boolean
  requiresTeam?: boolean
  requiresSuperAdmin?: boolean
  isActive?: (pathname: string, search: string) => boolean
}

const NAV_ENTRIES: NavEntry[] = [
  // Full parity with the EnMaaS navigation bar: My usage, API keys, Org usage,
  // My team, Routing, plus expandable Admin with subsections below.
  {
    to: '/account',
    label: 'My usage',
    isActive: (pathname, search) =>
      pathname === '/account' && new URLSearchParams(search).get('tab') !== 'keys',
  },
  {
    to: '/account?tab=keys',
    label: 'API keys',
    isActive: (pathname, search) =>
      (pathname === '/account' && new URLSearchParams(search).get('tab') === 'keys') ||
      pathname === '/management',
  },
  { to: '/dashboard', label: 'Org usage', requiresAdmin: true },
  { to: '/manager', label: 'My team', requiresTeam: true },
  { to: '/routing', label: 'Routing', requiresSuperAdmin: true },
]

export function AppShell({ children }: { children: React.ReactNode }) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)
  const [isSignOutOpen, setIsSignOutOpen] = useState(false)
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const { who } = useSession()
  const { sections: adminSections, ensureProbed } = useAdminSections()
  const activeAdminSection = adminSectionFromPath(location.pathname)
  const isAdminRoute = isAdminPath(location.pathname)
  const [adminExpanded, setAdminExpanded] = useState(isAdminRoute)
  const [prevAdminRoute, setPrevAdminRoute] = useState(isAdminRoute)
  if (isAdminRoute !== prevAdminRoute) {
    setPrevAdminRoute(isAdminRoute)
    if (isAdminRoute) setAdminExpanded(true)
  }
  const displayName = who?.display_name || who?.user || ''
  const initials =
    displayName
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?'
  const roleLabel = who?.isSuperAdmin ? ' (super admin)' : who?.isAdmin ? ' (admin)' : ''

  const entries = NAV_ENTRIES.filter(
    (e) =>
      (!e.requiresAdmin || who?.isAdmin || who?.isSuperAdmin) &&
      (!e.requiresTeam || who?.isSuperAdmin || who?.isManager) &&
      (!e.requiresSuperAdmin || who?.isSuperAdmin),
  )

  /**
   * Legacy parity: signing out is a two-step confirmation
   * (session_confirmation.go). GET /logout renders the dialog; POST /logout
   * clears the cookie and redirects to /login. Like the legacy dialog, the
   * SPA's Continue button submits a native form POST to /logout and lets
   * the browser follow the gateway's redirect — no fetch, no opaque
   * response to interpret.
   */

  const masthead = (
    <Masthead>
      <MastheadMain>
        <MastheadToggle>
          <PageToggleButton
            variant="plain"
            aria-label="Toggle navigation"
            isSidebarOpen={isSidebarOpen}
            onSidebarToggle={() => setIsSidebarOpen(!isSidebarOpen)}
          >
            <BarsIcon />
          </PageToggleButton>
        </MastheadToggle>
        <MastheadBrand onClick={() => navigate(homePathFor(who))}>
          <Brand />
        </MastheadBrand>
      </MastheadMain>
      <MastheadContent>
        <Toolbar>
          <ToolbarContent>
            <ToolbarGroup align={{ default: 'alignEnd' }}>
              <ToolbarItem>
                <Clock />
              </ToolbarItem>
              <ToolbarItem>
                <SettingsMenu />
              </ToolbarItem>
              {who?.user && (
                <ToolbarItem>
                  <Dropdown
                    isOpen={isUserMenuOpen}
                    onOpenChange={setIsUserMenuOpen}
                    onSelect={() => setIsUserMenuOpen(false)}
                    popperProps={{ position: 'end' }}
                    toggle={(toggleRef) => (
                      <MenuToggle
                        ref={toggleRef}
                        variant="plain"
                        isExpanded={isUserMenuOpen}
                        onClick={() => setIsUserMenuOpen((open) => !open)}
                        icon={<Avatar initials={initials} alt="" size="sm" />}
                      >
                        <span className="app-user-menu-name">
                          {displayName}
                          {roleLabel}
                        </span>
                        <CaretDownIcon className="app-user-menu-caret" />
                      </MenuToggle>
                    )}
                  >
                    <DropdownList>
                      <DropdownItem isDisabled description={who.user}>
                        Signed in as
                      </DropdownItem>
                      <DropdownItem onClick={() => navigate('/account')}>My account</DropdownItem>
                      <DropdownItem onClick={() => setIsSignOutOpen(true)}>Log out</DropdownItem>
                    </DropdownList>
                  </Dropdown>
                </ToolbarItem>
              )}
            </ToolbarGroup>
          </ToolbarContent>
        </Toolbar>
      </MastheadContent>
    </Masthead>
  )

  const sidebar = (
    <PageSidebar isSidebarOpen={isSidebarOpen}>
      <PageSidebarBody>
        <Nav aria-label="Primary navigation">
          <NavList>
            {entries.map((entry) => (
              <NavItem
                key={entry.to}
                itemId={entry.to}
                isActive={
                  entry.isActive
                    ? entry.isActive(location.pathname, location.search)
                    : location.pathname === entry.to ||
                      location.pathname.startsWith(`${entry.to}/`)
                }
              >
                <Link to={entry.to}>{entry.label}</Link>
              </NavItem>
            ))}
            {who?.isSuperAdmin && (
              <NavExpandable
                title="Admin"
                groupId="admin"
                id="nav-admin"
                isActive={isAdminRoute}
                isExpanded={adminExpanded}
                onExpand={(_event, expanded) => {
                  setAdminExpanded(expanded)
                  if (expanded) ensureProbed()
                }}
              >
                {adminSections.map((section) => {
                  const to = `/admin/${section.id}`
                  const isSectionActive = activeAdminSection === section.id
                  return (
                    <NavItem
                      key={to}
                      groupId="admin"
                      itemId={to}
                      isActive={isSectionActive}
                    >
                      <Link to={to}>{section.label}</Link>
                    </NavItem>
                  )
                })}
              </NavExpandable>
            )}
          </NavList>
        </Nav>
      </PageSidebarBody>
    </PageSidebar>
  )

  return (
    <Page masthead={masthead} sidebar={sidebar}>
      {children}
      <Modal
        title="Log out"
        isOpen={isSignOutOpen}
        onClose={() => setIsSignOutOpen(false)}
        variant="small"
      >
        {/* Native form POST, exactly like the legacy confirmation page:
            the gateway answers 302 -> /login and the browser follows it
            onto the SPA's login route with the session cleared. The
            gateway endpoint is root-relative by contract, like every
            other gateway path the app uses. */}
        <Form action={gatewayUrl('logout')} method="post">
          <p>Log out of this browser session?</p>
          <ModalFooter>
            <ActionList>
              <ActionListItem>
                <Button key="cancel" variant="link" type="button" onClick={() => setIsSignOutOpen(false)}>
                  Cancel
                </Button>
              </ActionListItem>
              <ActionListItem>
                <Button key="continue" variant="primary" type="submit">
                  Log out
                </Button>
              </ActionListItem>
            </ActionList>
          </ModalFooter>
        </Form>
      </Modal>
    </Page>
  )
}

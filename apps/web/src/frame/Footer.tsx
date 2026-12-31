import { lazy, Suspense, useRef, useState } from 'react'
import { BarChart3, Blocks, Cog, Globe, Megaphone } from 'lucide-react'
import { desktop } from '../app/desktop'
import { useOwner } from '../app/owner'
import { openOverlay, useOverlay } from '../app/overlays'
import { navigate, pagePath } from '../app/router'
import { useStore } from '../app/store'
import { Menu, MenuItem } from '../ui'
import { WorkspaceSwitcher, workspaceId } from '../WorkspaceSwitcher'
import { cloudDesktopPath, isElectronDesktop } from '../screens/settings/CloudAccess'
import { PlaceSwitch } from '@/app/_components/shell2/place-switch'
import { NightlyPill } from './NightlyPill'
import { UpdatePill } from './UpdatePill'

const CloudUpgrade = lazy(() => import('../screens/cloud/CloudUpgrade'))
const Feedback = lazy(() => import('./Feedback'))

/** In the desktop app, the menu of servers: this computer and Azaris Cloud. In
 * a browser, and in the desktop app's offline demo, the menu of workspaces.
 * Someone new to Cloud sees what it is and costs before it opens. */
function Workspace({ compact }: { compact?: boolean }) {
  const mode = useStore(s => s.mode), onDevice = useStore(s => s.onDevice)
  const [upgrade, setUpgrade] = useState(false)
  async function toCloud() {
    // An app that can't say opens Cloud itself, and asks first.
    if (await desktop()?.cloud?.known().catch(() => true) === false) setUpgrade(true)
    else window.open(cloudDesktopPath('app'), '_blank', 'noopener,noreferrer')
  }
  if (isElectronDesktop() && workspaceId({ mode, onDevice }) === 'live') {
    return <>
      <PlaceSwitch current="computer" compact={compact} onSwitch={() => void toCloud()}/>
      {upgrade && <Suspense><CloudUpgrade onClose={() => setUpgrade(false)}/></Suspense>}
    </>
  }
  return <WorkspaceSwitcher mode={mode} onDevice={onDevice} compact={compact}/>
}

/** The bottom of the sidebar: which workspace this is, Integrations and the
 * account menu. `compact` draws icons only, under the faces. */
export function Footer({ compact }: { compact?: boolean }) {
  const shown = useOverlay()?.kind === 'plugins'
  return <footer className={'fr-footer' + (compact ? ' fr-footer-compact' : '')}>
    <Workspace compact={compact}/>
    <button type="button" className="fr-footer-row" title={compact ? 'Integrations' : undefined} aria-label="Integrations"
      aria-haspopup="dialog" aria-expanded={shown} onClick={() => openOverlay({ kind: 'plugins' })}>
      <span><Blocks size={18}/></span>{!compact && 'Integrations'}
    </button>
    <NightlyPill compact={compact}/>
    <UpdatePill compact={compact}/>
    <AccountButton compact={compact} side="top"/>
  </footer>
}

/** The foot of the phone's list of agents. The account sits above the list. */
export function PhoneFooter() {
  return <footer className="fr-phone-footer">
    <Workspace/>
    <button type="button" className="fr-footer-row" onClick={() => openOverlay({ kind: 'plugins' })}><span><Blocks size={18}/></span>Integrations</button>
  </footer>
}

/** Opens Settings and Usage, which belong to the whole workspace, and the
 * feedback form. In the desktop app, also this workspace in the browser. */
export function AccountButton({ compact, side = 'bottom' }: { compact?: boolean; side?: 'top' | 'bottom' }) {
  const [open, setOpen] = useState(false)
  const [writing, setWriting] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const name = useOwner()?.name.trim() || 'Account'
  const openInBrowser = desktop()?.openInBrowser
  const go = (page: 'settings' | 'usage') => () => { setOpen(false); navigate(pagePath(page, '')) }
  return <>
    <button ref={anchor} type="button" className={compact ? 'fr-account-dot' : 'fr-footer-row fr-account'} aria-label="Account" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="fr-account-face">{[...name][0].toUpperCase()}</span>{!compact && <span className="fr-cut">{name}</span>}
    </button>
    <Menu open={open} onOpenChange={setOpen} anchorRef={anchor} side={side} align="start" className="fr-menu-56" label="Account">
      <MenuItem icon={<Cog/>} onSelect={go('settings')}>Settings</MenuItem>
      <MenuItem icon={<BarChart3/>} onSelect={go('usage')}>Usage</MenuItem>
      {openInBrowser && <MenuItem icon={<Globe/>} onSelect={() => { setOpen(false); openInBrowser().catch(() => {}) }}>Open in browser</MenuItem>}
      <MenuItem icon={<Megaphone/>} onSelect={() => { setOpen(false); setWriting(true) }}>Send feedback</MenuItem>
    </Menu>
    {writing && <Suspense><Feedback onClose={() => setWriting(false)}/></Suspense>}
  </>
}

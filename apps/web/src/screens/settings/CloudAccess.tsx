import type { AnchorHTMLAttributes, MouseEvent } from 'react'
import { Cloud, CreditCard, ExternalLink, LogIn, UserPlus } from 'lucide-react'
import './CloudAccess.css'

export type CloudIntent = 'app' | 'signin' | 'signup' | 'upgrade' | 'import'

export const CLOUD_URLS = Object.freeze({
  app: 'https://azaris.ai/app',
  signin: 'https://azaris.ai/app',
  signup: 'https://azaris.ai/signup',
  upgrade: 'https://azaris.ai/app/settings#plan',
  import: 'https://beta.azaris.ai/app/import-community',
}) as Readonly<Record<CloudIntent, string>>

export function isElectronDesktop(): boolean {
  return typeof navigator !== 'undefined' && /Electron\//.test(navigator.userAgent)
}

// A production desktop build marks its own window. Wording only: the desktop
// main process alone decides which Cloud opens.
export function isDesktopCloudBeta(): boolean {
  return isElectronDesktop() && !/\bAzarisCloud\/production\b/.test(navigator.userAgent)
}

/** Hosted profile import exists only on beta. */
export function cloudImportAvailable(): boolean {
  return !isElectronDesktop() || isDesktopCloudBeta()
}

export function cloudDesktopPath(intent: CloudIntent): string {
  if (!Object.hasOwn(CLOUD_URLS, intent)) throw new Error('Invalid cloud intent')
  return '/__azaris/cloud/' + intent
}

// This navigation carries no payload. Cloud asks the owner to pick a file.
export function openCloudImport() {
  window.open(isElectronDesktop() ? cloudDesktopPath('import') : CLOUD_URLS.import, '_blank', 'noopener,noreferrer')
}

export type CloudLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'target' | 'rel' | 'onClick'> & {
  intent: CloudIntent
  onOpen?: () => void
}

export function CloudLink({ intent, onOpen, children, ...rest }: CloudLinkProps) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (isElectronDesktop()) {
      event.preventDefault()
      window.open(cloudDesktopPath(intent), '_blank', 'noopener,noreferrer')
    }
    onOpen?.()
  }

  return (
    <a
      {...rest}
      href={CLOUD_URLS[intent]}
      target="_blank"
      rel="noopener noreferrer"
      onClick={handleClick}
    >
      {children}
    </a>
  )
}

export function CloudMenuSection({ onDismiss }: { onDismiss: () => void }) {
  const beta = isDesktopCloudBeta()

  return (
    <div className="az-cloud-menu">
      <div className="az-cloud-menu-head">
        <span>Azaris Cloud</span>
        {beta && <span className="az-cloud-beta">Desktop beta</span>}
      </div>
      {beta && (
        <p className="az-cloud-beta-note">
          Desktop beta — opens beta Cloud, isolated from this workspace.
        </p>
      )}
      <CloudLink intent="app" className="az-cloud-row" onOpen={onDismiss}>
        <Cloud size={16} aria-hidden="true" />
        <span>
          Azaris Cloud
          <small>
            Paid plan for always-on agents
          </small>
        </span>
        <ExternalLink size={14} aria-hidden="true" />
      </CloudLink>
      <div className="az-cloud-menu-actions">
        <CloudLink intent="signin" className="az-cloud-action" onOpen={onDismiss}>
          <LogIn size={13} aria-hidden="true" />
          Sign in
        </CloudLink>
        <CloudLink intent="signup" className="az-cloud-action" onOpen={onDismiss}>
          <UserPlus size={13} aria-hidden="true" />
          Sign up
        </CloudLink>
      </div>
      <CloudLink intent="upgrade" className="az-cloud-row az-cloud-upgrade" onOpen={onDismiss}>
        <CreditCard size={15} aria-hidden="true" />
        <span>
          See plans &amp; billing
          <small>Hosted Stripe checkout</small>
        </span>
        <ExternalLink size={13} aria-hidden="true" />
      </CloudLink>
      <p className="az-cloud-menu-note">
        Signing in keeps your memory, keys and chats on this device.
      </p>
    </div>
  )
}

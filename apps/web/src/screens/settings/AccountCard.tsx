import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { SettingsSection } from '@/app/app/settings/section'
import { SETTINGS_BUTTON } from '@/app/app/settings/ai-model-parts'
import { signIn, signOut, useAccount } from '../../app/account'
import { toastError } from '../../ui'

/** Opens the sign-in in a browser tab, and says where it went. */
export function useSignIn() {
  const [url, setUrl] = useState<string>()
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    try {
      const address = await signIn()
      setUrl(address)
      window.open(address, '_blank', 'noopener,noreferrer')
    } catch (error) { toastError('Couldn’t start the sign-in', error) }
    setBusy(false)
  }
  return { url, busy, go }
}

/** The optional Azaris account: what it is for, and the way in and out. */
export function AccountCard() {
  const account = useAccount()
  const { url, busy, go } = useSignIn()
  const [leaving, setLeaving] = useState(false)
  if (!account?.available) return null
  async function leave() {
    setLeaving(true)
    try { await signOut() } catch (error) { toastError('Couldn’t sign out', error) }
    setLeaving(false)
  }
  return <SettingsSection title="Azaris account"><div className="space-y-4 text-[13px] text-muted-foreground">
    <h3 className="text-sm font-medium text-foreground">Azaris account</h3>
    {account.email ? <>
      <p>Signed in as <span className="text-foreground">{account.email}</span>. The same account works in Azaris Cloud. What you do here isn’t linked to it.</p>
      <button type="button" className={SETTINGS_BUTTON} disabled={leaving} onClick={() => void leave()}>Sign out of Azaris account</button>
    </> : <>
      <p>Optional and free. Azaris works the same without one. With an account you can move to Azaris Cloud later without signing up again. Your agents, chats, files and keys stay on this computer.</p>
      <button type="button" className={SETTINGS_BUTTON} disabled={busy} onClick={() => void go()}><ExternalLink className="size-3.5"/>Create account or sign in</button>
      {url && <p role="status">Finish in your browser. Nothing opened? <a className="text-foreground underline underline-offset-2" href={url} target="_blank" rel="noopener noreferrer">Open the sign-in page</a></p>}
    </>}
  </div></SettingsSection>
}

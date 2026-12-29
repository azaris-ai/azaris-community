import type { ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { AccountButton } from './Footer'

/** Settings and Usage are about the workspace, not an agent, so they cover
 * the frame. The arrow leads back to where the owner was. */
export const AccountFrame = ({ title, back, onBack, children }: { title: string; back: string; onBack: () => void; children: ReactNode }) =>
  <div className="fr-account-page">
    <header>
      <button type="button" aria-label={back} onClick={onBack}><ChevronLeft size={20}/><span>{back}</span></button>
      <h1>{title}</h1>
      {title !== 'Settings' && <AccountButton compact/>}
    </header>
    <main>{children}</main>
  </div>

import { useEffect, useState } from 'react'
import { navigate, pagePath } from '../../app/router'
import { UsagePlans } from '@/app/app/usage/usage-plans'
import { left, limitName, planNames, tightest, type UsagePlan } from '@/lib/usage-plans'
import { ModelMark } from '../../ModelMark'
import { LimitsDialog } from '../settings/ConnectDialogs'
import { useAccounts } from '../usage/accounts'
import { planSettings } from '../usage/Usage'
import { Popup } from './Popup'

/** Next to the model: what is left of the plan it runs on, or that it runs on one. A click shows every plan. */
export function PlanLeft({ provider, model, busy }: { provider: string; model: string; busy: boolean }) {
  const { accounts, refresh, redeem } = useAccounts(true, provider)
  useEffect(() => {
    const look = () => { if (!document.hidden) void refresh() }
    look() // a reply that just ended used some
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('focus', look)
      document.removeEventListener('visibilitychange', look)
    }
  }, [busy, refresh])
  const plan = accounts?.find(a => a.provider === provider), limit = tightest(plan, model)
  const [asking, setAsking] = useState(false)
  if (!plan || plan.expired || !limit && !plan.manage) return null
  const name = planNames[provider], rest = limit && left(limit)
  // OpenAI wants people to see that they use their plan.
  const using = plan.manage && `Using ${name} plan`
  const amount = rest !== undefined && `${rest}% left`
  return <>
    <Popup width="w-[340px]" className={rest !== undefined && rest <= 10 ? 'text-amber-400' : undefined} label={limit ? `${rest}% left of your ${name} plan` : using!}
      title={limit ? `${name} · ${limitName(limit)} limit: ${rest}% left` : using} trigger={<>
        {rest !== undefined ? <Ring rest={rest}/> : <span className="min-[481px]:hidden"><ModelMark provider={provider} size={14}/></span>}
        <span className="max-[480px]:hidden">{[using, amount].filter(Boolean).join(' · ')}</span></>}>
      <Every accounts={accounts!} refresh={refresh} redeem={redeem} onShow={() => setAsking(true)}/>
    </Popup>
    {asking && <LimitsDialog onClose={() => setAsking(false)} onConnected={() => { setAsking(false); void refresh(true) }}/>}
  </>
}

function Every({ accounts, refresh, redeem, onShow }: { accounts: UsagePlan[]; refresh: (all: boolean) => Promise<void>; redeem: () => Promise<void>; onShow: () => void }) {
  useEffect(() => { void refresh(true) }, [refresh])
  return <div className="p-2.5">
    <UsagePlans small plans={accounts.filter(a => !a.unknown || a.manage)} mark={provider => <ModelMark provider={provider} size={16}/>} settingsHref={planSettings()} onRedeem={redeem} onShow={onShow}/>
    <button type="button" className="mt-3 -mb-1 -ml-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
      onClick={() => navigate(pagePath('usage', ''))}>Open Usage</button>
  </div>
}

const around = 2 * Math.PI * 6
const Ring = ({ rest }: { rest: number }) => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
  <circle cx="8" cy="8" r="6" opacity=".2"/>
  <circle cx="8" cy="8" r="6" strokeDasharray={`${rest / 100 * around} ${around}`} transform="rotate(-90 8 8)"/>
</svg>

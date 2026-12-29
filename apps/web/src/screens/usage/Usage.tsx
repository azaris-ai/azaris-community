import { useMemo, useState } from 'react'
import { UsageScreen } from '@/app/app/usage/usage-screen'
import type { AgentUsage } from '@/lib/usage-plans'
import type { UsageSession } from '@/lib/usage-sums'
import { pagePath } from '../../app/router'
import { ModelMark } from '../../ModelMark'
import { listed, sourceLabel, type SessionList } from '../activity/sessions'
import { LimitsDialog } from '../settings/ConnectDialogs'
import { useAccounts } from './accounts'
import { useRead } from '../useRead'

/** Where an expired sign-in is connected again. */
export const planSettings = () => pagePath('agent-settings', '') + '#ai-model'

/** The hosted product's page (shared/): what is left of the plans, which all agents share. An agent whose model is paid per token also gets what it used and about what that cost. */
export function Usage({ agent, name, replay }: { agent: string; name: string; replay?: boolean }) {
  const { data, error, loading, refresh } = useRead<SessionList>(agent, '/api/sessions')
  const plans = useAccounts(!replay)
  const team = useRead<AgentUsage>(agent, '/api/usage/agents')
  const [asking, setAsking] = useState(false)
  const sessions = useMemo(() => data && listed(data.sessions).map((s): UsageSession => ({
    model: s.model, input: s.input, output: s.output, cost: s.cost ?? 0, startedAt: s.startedAt || s.activeAt, run: s.source === 'routine',
    channel: s.source === 'routine' ? `Scheduled · ${s.routine || 'a routine since removed'}` : sourceLabel(s.source),
  })), [data])
  return <div className="tw h-full min-h-0">
    <UsageScreen name={name} plans={plans.accounts} byAgent={team.data && team.data.agents > 1 ? team.data : undefined} sessions={sessions} tokensOnly={data?.plan} plansOnly={!data?.counted || data.plan}
      error={data ? undefined : error} loading={loading || plans.loading} onRefresh={() => { void refresh(); void plans.refresh(); void team.refresh() }}
      notice={data && !data.counted ? replay ? 'Replay doesn’t use a model, so there is nothing to count.' : 'Usage shows while your agent is running.' : undefined}
      mark={provider => <ModelMark provider={provider} size={16}/>} settingsHref={planSettings()} onRedeem={plans.redeem} onShow={() => setAsking(true)}/>
    {asking && <LimitsDialog onClose={() => setAsking(false)} onConnected={() => { setAsking(false); void plans.refresh() }}/>}
  </div>
}

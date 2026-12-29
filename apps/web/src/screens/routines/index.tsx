import { navigate, pagePath, useRoute } from '../../app/router'
import { useAgent, useStatus } from '../../app/store'
import { Routines } from './Routines'

export default function RoutinesScreen() {
  const { id, name } = useAgent()
  const status = useStatus()
  const marked = useRoute().query.get('job') ?? undefined
  return status ? <Routines key={id} agent={id} name={name} marked={marked} setupNeeded={status.managed && !status.configured}
    onSetup={() => navigate(pagePath('agent-settings', id))}/> : null
}

import { useAgent, useStatus } from '../../app/store'
import { Usage } from './Usage'

export default function UsageScreen() {
  const { id, name } = useAgent()
  return <Usage key={id} agent={id} name={name} replay={useStatus()?.mode === 'replay'}/>
}

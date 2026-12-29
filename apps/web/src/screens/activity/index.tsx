import { useAgent } from '../../app/store'
import { Activity } from './Activity'

export default function ActivityScreen() {
  const { id, name } = useAgent()
  return <Activity key={id} agent={id} name={name}/>
}

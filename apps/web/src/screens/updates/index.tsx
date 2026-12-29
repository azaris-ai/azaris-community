import { useAgent } from '../../app/store'
import { Updates } from './Updates'

export default function UpdatesScreen() {
  const { id, name } = useAgent()
  return <Updates key={id} agent={id} name={name}/>
}

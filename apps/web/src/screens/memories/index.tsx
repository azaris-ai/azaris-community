import { useAgent } from '../../app/store'
import { Memories } from './Memories'

export default function MemoriesScreen() {
  const agent = useAgent()
  return <Memories key={agent.id} agent={agent}/>
}

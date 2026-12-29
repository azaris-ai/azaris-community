import { useAgent } from '../../app/store'
import { Terminal } from './Terminal'

export default function TerminalScreen() {
  const { id, name } = useAgent()
  return <Terminal key={id} agent={id} name={name}/>
}

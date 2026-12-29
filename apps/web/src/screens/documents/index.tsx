import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '../../app/queryClient'
import { useAgent } from '../../app/store'
import { Documents } from './Documents'

export default function DocumentsScreen() {
  const agent = useAgent()
  return <QueryClientProvider client={queryClient}><Documents key={agent.id} agent={agent.id} name={agent.name}/></QueryClientProvider>
}

import { queryOptions } from '@tanstack/react-query'
import { getState } from '../../app/store'
import { serverSource } from './library'
import { sampleSource } from './sample'

/** An agent's document library. In Replay it lives in this tab. */
export const documentSource = (agent: string) => getState().mode === 'replay' ? sampleSource : serverSource(agent)

export const documentsOptions = (agent: string) => queryOptions({
  queryKey: ['agent', agent, 'documents'],
  queryFn: ({ signal }) => documentSource(agent).load(signal),
  // A load that failed is tried again until it works.
  refetchInterval: query => query.state.error ? 5000 : false,
})

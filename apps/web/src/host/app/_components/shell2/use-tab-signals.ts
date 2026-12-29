import { useSignals } from '../../../../app/store'

export const useUpdatesUnread = (agent: string) => useSignals(agent).updates
export const useRoutineFailing = (agent: string) => useSignals(agent).routineFailed

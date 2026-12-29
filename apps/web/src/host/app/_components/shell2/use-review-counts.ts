import { useSignals } from '../../../../app/store'

export const useReviewCount = (agent: string) => useSignals(agent).review

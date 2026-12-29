import { useSyncExternalStore } from 'react'

// Below this the frame is the phone's.
const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 767px)') : undefined

export const isNarrow = () => !!query?.matches
export const useNarrow = () => useSyncExternalStore(update => {
  query?.addEventListener('change', update)
  return () => query?.removeEventListener('change', update)
}, isNarrow, () => false)

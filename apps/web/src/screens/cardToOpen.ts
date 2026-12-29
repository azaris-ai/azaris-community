import { createContext, useContext } from 'react'

/** The card a link asked for, in the window that is opening, and what closing
 * it goes back to when that isn't the window. */
const CardToOpen = createContext<{ id?: string; onBack?: () => void }>({})
export const CardToOpenProvider = CardToOpen.Provider
export const useCardToOpen = () => useContext(CardToOpen)

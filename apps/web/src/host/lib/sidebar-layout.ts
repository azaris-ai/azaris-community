import { useSidebarLayout } from '../../app/preferences'

export { useSidebarLayout }

/** Whether the open agent's chats have a column of their own. */
export const useChatColumnShown = () => useSidebarLayout() !== 'tree'

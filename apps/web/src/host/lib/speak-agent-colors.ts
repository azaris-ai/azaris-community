import { usePreference } from '../../app/preferences'

/** "Agent colours in Speak", in Settings → Preferences. */
export const useSpeakAgentColors = () => usePreference('agent-colors')

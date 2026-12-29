// Which of the shared code's switches are on here. An unknown one is off.
const on = new Set(['htmlRender', 'chatDecisionButtons', 'toolCallIcons', 'chatMarkdownV2', 'dictation', 'speakCall', 'suggestedReplies', 'modelPicker', 'typedModelIds', 'keyboardShortcuts'])

export const isFeatureEnabled = (name: string) => on.has(name)
/** Only asked for where there is no window. */
export const PROD_URL = 'http://localhost'

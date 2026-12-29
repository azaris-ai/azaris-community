export const prompts = {
  Bug: 'What happened, and what did you expect instead? Steps to reproduce help a lot.',
  Feature: 'What would you like your agent to be able to do?',
  Integration: 'Which tool or service should we connect, and what would your agent do with it?',
}
export type Kind = keyof typeof prompts

export function issueDraft(kind: Kind, text: string) {
  const draft = new URL('https://github.com/azaris-ai/azaris-community/issues/new')
  draft.searchParams.set('title', kind + ' — ' + text.trim().split('\n')[0].slice(0, 72))
  draft.searchParams.set('body', text.trim())
  return draft.href
}

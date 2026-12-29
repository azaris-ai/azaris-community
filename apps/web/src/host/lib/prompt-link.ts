// A link that brings text for the box (src/app/promptLink.ts) opens a chat
// with that text as its draft, so the box itself has nothing to fetch.
type Prompt = { text: string }
export const takePendingPrompt = (): Prompt | null => null
export const draftWithPrompt = (draft: string, text: string) => ({ text: draft + text, afterDraft: !!draft })
export const promptLinkNotice = (_prompt: Prompt, _afterDraft: boolean) => ''

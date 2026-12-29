import type { SecretAnswerResult } from '@/lib/secret-requests'
import { chatSession } from '../../app/conversation'

/** What the card says about where a value goes, and has gone. */
export const secretPromise = (_forScripts: boolean | undefined, saved: boolean) => saved ? 'Saved. It never appears in the chat.'
  : 'It goes straight into your agent’s settings on this computer. It never appears in the chat.'

/** Names one card: a chat and the step in it that asks. */
export const secretRequestId = (chat: string, step: string) => chat + '/' + step

export async function sendSecretAnswer(agent: string, request: string, answer: { value: string } | { decline: true }): Promise<SecretAnswerResult> {
  const cut = request.indexOf('/')
  const step = { id: request.slice(cut + 1) } as Parameters<ReturnType<typeof chatSession>['respond']>[0]
  try {
    await chatSession(agent, request.slice(0, cut)).respond(step, 'value' in answer ? answer.value : answer)
    return { ok: true, status: 'value' in answer ? 'provided' : 'declined' }
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Couldn’t send your answer. Try again.' } }
}

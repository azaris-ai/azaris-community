import { stripGoalMarker } from '@/lib/goal-marker'
import type { AgentOutput } from '@/lib/types'
import { agentFetch } from '../../../api/client'
import type { ChatFile } from '../../../api/types'
import { fileAt, filePath } from '../../lib/agent-files'
import { pages } from '../../../screens/conversation/pages'

// What a reply holds besides its words: files, and pages the agent wrote.

export type HtmlRender = { id: string; title: string; html: string }

const line = /^MEDIA:(\/files\/\S+)[ \t]*$/gm
const picture = /\.(png|jpe?g|gif|webp|avif)$/i

/** A reply's text with its files at the end, the way the shared chat reads it. */
export const withFiles = (text: string, files: ChatFile[] = []) =>
  files.length ? [text, ...files.map(f => 'MEDIA:' + filePath(f))].filter(Boolean).join('\n') : text

export function parseAgentMessage(content: string) {
  const paths: string[] = [], htmlRenders: HtmlRender[] = []
  const words = content.replace(line, (_, path: string) => { paths.push(path); return '' })
  const text = pages(words).flatMap((part, i) => {
    if (typeof part === 'string') return part
    if ('html' in part) htmlRenders.push({ id: 'page' + i, title: part.title, html: part.html })
    return []
  }).join('\n\n')
  return {
    text: stripGoalMarker(text), htmlRenders,
    mediaPaths: paths.filter(p => picture.test(p)), attachmentPaths: paths.filter(p => !picture.test(p)),
  }
}

export const agentMediaUrl = (agent: string, path: string) =>
  '/api/file?' + new URLSearchParams({ id: fileAt(path)?.id ?? '', agent })

/** Where a file the owner attached downloads from, when it can. */
export const attachedFileUrl: (agent: string, path: string) => string | undefined = agentMediaUrl

type Opened = { state: 'ready'; size?: number; output?: AgentOutput } | { state: 'failed'; error: string }

/** A file somebody wants to look at, once it is known to be there. */
export async function openAgentMedia(agent: string, path: string, _wait: { onSaving: () => void; cancelled: () => boolean }): Promise<Opened> {
  const url = agentMediaUrl(agent, path)
  try {
    const response = await agentFetch(url, { agent, method: 'HEAD' })
    if (!response.ok) return { state: 'failed', error: 'This file is no longer available.' }
    const { id, name } = fileAt(path)!, size = Number(response.headers.get('Content-Length')) || 0
    return { state: 'ready', size, output: {
      id, filename: name, size, content_type: response.headers.get('Content-Type') ?? '', channel: 'chat', source_path: path, created_at: '',
      url, link_url: url, download_url: url + '&download=1',
    } }
  } catch (error) { return { state: 'failed', error: error instanceof Error ? error.message : 'Couldn’t load this file. Try again.' } }
}

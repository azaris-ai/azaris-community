// What a voice says of a reply. It leaves out what makes no sense to hear:
// code, addresses, paths and ids, pictures, markup and the inside of tables.

const fence = /^\s{0,3}(`{3,}|~{3,})/
const row = /^\s*\|.*\|\s*$/
const rule = /^\s*(?:[-*_]\s*){3,}$/
const own = /^\s*(?:MEDIA:|DECISION:)/
const mark = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ x]\]\s+)?)?/i
const emoji = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{20E3}]+(?:\u{200D}[\p{Extended_Pictographic}\u{FE0F}]+)*/gu
const address = /\b(?:https?:\/\/|www\.)[!-~]+/gi
const path = /(?<![\w<])(?:~|\.{1,2})?(?:\/[\w.@~-]+){2,}\/?/g
const id = /\b(?=[\da-f-]*\d)(?=[\da-f-]*[a-f])[\da-f]{8,}(?:-[\da-f]{4,})*\b/gi

/** One line or sentence as it is said, or '' when there is nothing to say. */
export function said(text: string) {
  const plain = text.replace(mark, '').replace(/’/g, "'")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(address, found => /[.,;:!?)]+$/.exec(found)?.[0] ?? '')
    .replace(path, found => /\.$/.exec(found)?.[0] ?? '').replace(id, '')
    .replace(emoji, ' ').replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\*\*|__|~~|`/g, '').replace(/(^|[\s(“"'])[*_](?=\S)|(?<=\S)[*_](?=$|[\s).,;:!?”"'])/g, '$1')
    .replace(/\s+/g, ' ').replace(/\(\s*\)/g, '').replace(/\s+([.,;:!?])/g, '$1').trim()
  return /[\p{L}\p{N}]/u.test(plain) ? plain : ''
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => said(c)).filter(Boolean)
const ended = (text: string) => /[.!?…:;,。！？]["')\]”’]*$/.test(text) ? text.replace(/[:;,]$/, '.') : text + '.'

// A full stop after these, a single letter or a number ends no sentence.
const short = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|approx|No|e\.g|i\.e|a\.m|p\.m|\p{L}|\d+)\.$/iu
const stop = /[.!?…]+["')\]*_”’]*(?=\s)|[。！？]+[」』）]*/g

/** Where the sentence that starts at `from` ends, or -1. */
function sentenceEnd(line: string, from: number, least: number) {
  stop.lastIndex = from
  for (let m; (m = stop.exec(line));) {
    const end = m.index + m[0].length
    if (end - from >= least && !(m[0] === '.' && short.test(line.slice(from, end)))) return end
  }
  return -1
}

const longest = 220

/** Cuts what can be said already from the reply after `from`. The rest waits
 * for more of the reply, unless `flush` says there is none. `eager` lets the
 * first piece end at a comma, so that the voice starts sooner. */
export function cut(text: string, from: number, { flush = false, eager = false } = {}): { pieces: string[]; to: number } {
  const pieces: string[] = []
  const say = (raw: string, whole: boolean) => {
    const words = said(raw)
    if (words) pieces.push(whole ? ended(words) : words)
  }
  let at = from
  while (at < text.length) {
    const lineStart = at === 0 || text[at - 1] === '\n'
    const newline = text.indexOf('\n', at)
    const end = newline < 0 ? text.length : newline, whole = newline >= 0 || flush
    const line = text.slice(at, end)
    const open = lineStart ? fence.exec(line) : null
    if (open) {
      const close = new RegExp(`^\\s{0,3}${open[1][0]}{${open[1].length},}\\s*$`, 'm').exec(text.slice(end))
      if (!close && !flush) break
      at = close ? end + close.index + close[0].length : text.length
      continue
    }
    // The start of a fence, a row or a line of ours may still be arriving.
    if (lineStart && !whole && /^\s*(?:[`~|]|[A-Z]{1,8}:?$)/.test(line)) break
    if (lineStart && own.test(line)) {
      if (!whole) break
      at = end + 1
      continue
    }
    if (lineStart && row.test(line)) {
      let last = end
      while (last < text.length) {
        const next = text.indexOf('\n', last + 1), more = text.slice(last + 1, next < 0 ? undefined : next)
        if (!/^\s*\|/.test(more)) break
        last = next < 0 ? text.length : next
      }
      if (last >= text.length - 1 && !flush) break // there may be more rows
      const head = cells(line)
      if (head.length) pieces.push(ended(head.join(', ')))
      at = last + 1
      continue
    }
    if (rule.test(line) || !line.trim()) {
      if (!whole) break
      at = end + 1
      continue
    }
    // Sentences of a paragraph or a list item, short ones joined.
    const first = eager && !pieces.length
    let next = sentenceEnd(line, 0, first ? 2 : 40)
    if (next < 0 && first) {
      const comma = /[,;:–—](?=\s)/g
      comma.lastIndex = 24
      const m = comma.exec(line)
      if (m) next = m.index + 1
    }
    if (next < 0 && line.length > longest) {
      const head = line.slice(0, longest), soft = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '))
      next = soft > 80 ? soft + 1 : Math.max(head.lastIndexOf(' '), 80)
    }
    if (next > 0 && next < line.trimEnd().length) {
      say(line.slice(0, next), false)
      at += next
      // The mark of a list belongs to the line's start only.
      while (text[at] === ' ') at++
      continue
    }
    if (!whole) break
    say(line, true)
    at = Math.min(end + 1, text.length)
  }
  return { pieces, to: at }
}

/** A thought as sentences. Its headlines can stick to what follows them. */
export const unstuck = (thought: string) =>
  thought.replace(/([.!?:])(\*\*[^*\n]{3,120}\*\*)/g, '$1\n$2').replace(/(\*\*[^*\n]{3,120}\*\*)(?=[\p{L}"'(])/gu, '$1\n')

/** All of a finished reply. */
export const spokenPieces = (text: string) => cut(text, 0, { flush: true, eager: true }).pieces

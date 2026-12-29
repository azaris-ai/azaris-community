export type Page = { title: string; html: string }

/** Pages the agent wrote into its reply, in a code block marked azaris-page.
 * One that is still being written has no end yet. */
export function pages(content: string): (string | Page | { title: string; writing: true })[] {
  if (!content.includes('azaris-page')) return [content]
  const parts: ReturnType<typeof pages> = []
  let from = 0
  for (const open of content.matchAll(/^(`{3,}|~{3,})azaris-page[ \t]*(.*)$/gm)) {
    if (open.index < from) continue
    const start = open.index + open[0].length + 1
    const end = new RegExp('^' + open[1] + '[ \\t]*$', 'm').exec(content.slice(start))
    if (content.slice(from, open.index).trim()) parts.push(content.slice(from, open.index))
    const title = open[2].trim().replace(/\s+/g, ' ').slice(0, 120) || 'Page'
    if (!end) { parts.push({ title, writing: true }); return parts }
    parts.push({ title, html: content.slice(start, start + end.index) })
    from = start + end.index + end[0].length
  }
  if (content.slice(from).trim()) parts.push(content.slice(from))
  return parts
}

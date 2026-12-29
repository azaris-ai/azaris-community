/** Copy text, and say whether it worked. A page opened over plain http on a
 * home network has no clipboard of its own, so the old way is the second try. */
export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true } catch { /* The old way, then. */ }
  const area = document.createElement('textarea'), before = document.activeElement
  area.value = text
  area.readOnly = true
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
  document.body.append(area)
  area.focus({ preventScroll: true })
  area.select()
  let done = false
  try { done = document.execCommand('copy') } catch { /* Neither way works here. */ }
  area.remove()
  if (before instanceof HTMLElement) before.focus({ preventScroll: true })
  return done
}

import type { AnchorHTMLAttributes, MouseEvent } from 'react'
import { activeAgent, getState } from '../../app/store'
import { linkAction, openAction } from '../../replyLinks'
import { go } from './navigation'

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean; scroll?: boolean }

/** A link inside the app. One that stands for a card or a page of the agent
 * opens it where the owner already is. */
export default function Link({ href, prefetch: _prefetch, scroll: _scroll, onClick, ...rest }: Props) {
  return <a {...rest} href={href} onClick={(e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    const action = linkAction(href), agent = activeAgent(getState())?.id
    if (action && agent && !new URL(href, location.origin).hash) openAction(action, agent)
    else go(href)
  }}/>
}

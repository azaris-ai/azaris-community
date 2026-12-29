import type { CSSProperties } from 'react'
import { agentTint } from '@azaris/ui/agent-face'

// The colour of a letter and of its dot in the picker, and of the tile behind
// it. They are stronger than the two the bot's face is drawn with.
const shades: Record<string, [ink: string, tile: string]> = {
  red: ['#ff6467', '#fb2c36'], orange: ['#ff8904', '#ff6900'], amber: ['#ffb900', '#fe9a00'], yellow: ['#fdc700', '#f0b100'],
  lime: ['#9ae600', '#7ccf00'], green: ['#05df72', '#00c950'], emerald: ['#00d492', '#00bc7d'], teal: ['#00d5be', '#00bba7'],
  cyan: ['#00d3f3', '#00b8db'], sky: ['#00bcff', '#00a6f4'], indigo: ['#7c86ff', '#615fff'], violet: ['#a684ff', '#8e51ff'],
  purple: ['#c27aff', '#ad46ff'], fuchsia: ['#ed6aff', '#e12afb'], pink: ['#fb64b6', '#f6339a'], rose: ['#ff637e', '#ff2056'],
  slate: ['#90a1b9', '#62748e'],
}
const mix = (colour: string, percent: number) => `color-mix(in oklab, ${colour} ${percent}%, transparent)`

export function tileStyle(color: string | undefined): CSSProperties {
  const { name } = agentTint(color)
  const [ink, back, edge] = name === 'black' ? ['#f4f4f5', '#09090b', 'rgb(255 255 255 / 20%)']
    : name === 'white' ? ['#18181b', '#fff', 'rgb(0 0 0 / 15%)']
    : name === 'blue' || !shades[name] ? ['var(--primary)', mix('var(--primary)', 10), mix('var(--primary)', 20)]
    : [shades[name][0], mix(shades[name][1], 10), mix(shades[name][1], 25)]
  return { '--tile-ink': ink, '--tile': back, '--tile-edge': edge } as CSSProperties
}

/** The dot that stands for a colour in the picker. */
export const dotStyle = (name: string): CSSProperties =>
  name === 'black' ? { background: '#09090b', '--dot-edge': 'rgb(255 255 255 / 30%)' } as CSSProperties
    : name === 'white' ? { background: '#fff', '--dot-edge': 'rgb(0 0 0 / 20%)' } as CSSProperties
    : { background: shades[name]?.[0] ?? 'var(--primary)' }

// The app's icon as the Dock shows it, and the dark one for nightly updates.
import { Resvg } from '@resvg/resvg-js'

function swap(svg, from, to) {
  if (!svg.includes(from)) throw Error('The logo changed. Update icons.mjs: '+from)
  return svg.replaceAll(from,to)
}

/** With the room macOS leaves around an icon. */
export const dockIcon = (svg, width) =>
  new Resvg(swap(svg,'viewBox="0 0 32 32"','viewBox="-3 -3 38 38"'),{fitTo:{mode:'width',value:width}}).render().asPng()

const dark = [
  ['rx="8.6" fill="#fff"','rx="8.6" fill="#0b1020"'],
  ['stroke="#0b1020" stroke-opacity=".12"','stroke="#fff" stroke-opacity=".22"'],
  ['fill="#001a52"','fill="#fff"'],
  ['"#001a53"','"#d6ecff"'], ['"#012665"','"#b3dcff"'], ['"#003b87"','"#86c8ff"'],
  ['"#0058b0"','"#55b1ff"'], ['"#0074d2"','"#2b9dff"'], ['"#0092ef"','"#1294ff"'],
]

/** The same logo in light colors on a dark tile. */
export const nightlyLogo = svg => dark.reduce((out,[from,to]) => swap(out,from,to),svg)

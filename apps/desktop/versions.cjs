// The two kinds of version there are. A regular release is 0.9.0. The nightly
// builds that lead up to it are 0.9.0-nightly.41, 0.9.0-nightly.42 and so on.
// Every nightly comes before its release and after the one before that, so an
// app on either kind of update only ever moves forward.
'use strict'
const NUMBER = '(0|[1-9]\\d*)'
const VERSION = new RegExp('^'+[NUMBER,NUMBER,NUMBER].join('\\.')+'(?:-nightly\\.([1-9]\\d*))?$')

/** Null for anything else. `release` is the regular version it is or leads up to. */
function parseVersion(version) {
  const match = VERSION.exec(version ?? '')
  if (!match) return null
  const numbers = match.slice(1,4).map(Number)
  return {numbers, release:numbers.join('.'), nightly:match[4] ? Number(match[4]) : null}
}

/** Above zero when a is newer. */
function compareVersions(a, b) {
  const [x,y] = [a,b].map(parseVersion)
  if (!x || !y) throw Error('Expected versions like 1.2.3 or 1.2.3-nightly.4')
  const order = v => [...v.numbers, v.nightly ?? Infinity]
  const [left,right] = [order(x),order(y)], i = left.findIndex((n,at) => n !== right[at])
  return i < 0 ? 0 : left[i] > right[i] ? 1 : -1
}

module.exports = {parseVersion, compareVersions}

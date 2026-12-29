// When talking over the agent counts as interrupting it. The microphone stays
// on while it works and speaks, and three things must not stop it: its own
// voice coming back from the speakers, listening noises ("mm-hmm", "okay")
// and a single stray word. Hosted Azaris uses the same rules and words.

const listening = new Set(['ah', 'all', 'alright', 'cool', 'exactly', 'good', 'got', 'great', 'hmm', 'huh', 'i', 'it', 'mhm',
  'mm', 'nice', 'oh', 'ok', 'okay', 'perfect', 'right', 'see', 'sure', 'thank', 'thanks', 'true', 'uh', 'um', 'wow', 'yeah', 'yep',
  'yes', 'you', 'yup'])

/** One of these is enough. */
const stopping = new Set(['actually', 'cancel', 'hang', 'hold', 'no', 'nope', 'pause', 'sorry', 'stop', 'wait'])

const wordsOf = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ').split(/\s+/).filter(Boolean)

/** Whether what was heard has anything in it besides noises like "hmm". */
export const isTalk = (text: string) => wordsOf(text).some(w => !/^(?:h+m+|m+h*m*|u+[hm]+|a+h+|e+[hm]+)$/.test(w))

export function interrupts(heard: string, spoken: string) {
  const words = notEchoed(wordsOf(heard), wordsOf(spoken).slice(-600))
  if (words.some(w => stopping.has(w))) return true
  // Japanese and Chinese have no spaces: the length stands in.
  if (/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(heard)) return [...words.join('')].length >= 4
  return words.filter(w => !listening.has(w)).length >= 2
}

/** The heard words outside the longest match, in order, with what was said. */
export function notEchoed(heard: string[], said: string[]) {
  const n = heard.length, m = said.length
  if (!n || !m) return heard
  const match = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    match[i][j] = heard[i] === said[j] ? match[i + 1][j + 1] + 1 : Math.max(match[i + 1][j], match[i][j + 1])
  const left: string[] = []
  for (let i = 0, j = 0; i < n;) {
    if (j < m && heard[i] === said[j]) { i++; j++ }
    else if (j < m && match[i][j + 1] >= match[i + 1][j]) j++
    else left.push(heard[i++])
  }
  return left
}

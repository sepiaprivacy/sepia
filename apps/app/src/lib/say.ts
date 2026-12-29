// Small words every place of the app says the same way: numbers, days and lists.

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

/** "three", "43", "1,204". Beside a unit such as "43 sites" the figure stands: use `nf` there. */
export const num = (n: number): string => (n >= 0 && n <= 10 ? WORDS[n]! : n.toLocaleString('en-US'))
export const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
export const Num = (n: number): string => upper(num(n))
export const many = (n: number, one: string, more = `${one}s`): string => (n === 1 ? one : more)
export const listed = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
/** "June's", "James'". Null: the reader. */
export const whose = (name: string | null): string => (name ? `${name}${name.endsWith('s') ? '’' : '’s'}` : 'your')

const DAY = 86_400_000
const startOf = (at: number) => new Date(at).setHours(0, 0, 0, 0)
/** Days from `from` to `to` on the reader's calendar. */
export const daysApart = (from: number, to: number): number => Math.round((startOf(to) - startOf(from)) / DAY)

/** "today", "yesterday", "Thursday" within a week, else "December 19", with its year when that is not clear. */
export function day(at: number, now = Date.now()): string {
  const n = daysApart(now, at)
  if (n === 0) return 'today'
  if (n === -1) return 'yesterday'
  if (n === 1) return 'tomorrow'
  const d = new Date(at)
  if (n < 0 && n > -7) return d.toLocaleDateString('en-US', { weekday: 'long' })
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(Math.abs(n) > 300 ? { year: 'numeric' } : {}) })
}
/** The same as the start of a line. */
export const Day = (at: number, now = Date.now()): string => upper(day(at, now))
/** The same inside a sentence: "today", "on Thursday", "on December 19". */
export const onDay = (at: number, now = Date.now()): string => (Math.abs(daysApart(now, at)) < 2 ? day(at, now) : `on ${day(at, now)}`)
/** For what is planned roughly: "around March 9", "soon" once its day has come. */
export const around = (at: number, now = Date.now()): string => (daysApart(now, at) < 1 ? 'soon' : daysApart(now, at) === 1 ? 'tomorrow' : `around ${day(at, now)}`)
/** The date beside a step: "Nov 12". */
export const shortDay = (at: number, now = Date.now()): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(Math.abs(daysApart(now, at)) > 300 ? { year: 'numeric' } : {}) })
export const month = (at: number, now = Date.now()): string => new Date(at).toLocaleDateString('en-US', { month: 'long', ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) })
/** "December 23, 2026, 10:47 AM", as the head of a letter has it. */
export const moment = (at: number): string => `${new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}, ${new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`

/** Text cut where words of `marks` stand, so that they can be marked: every second piece is one of them. */
export function cutAtMarks(text: string, marks: readonly string[]): string[] {
  const wanted = [...new Set(marks.map((m) => m.trim()).filter((m) => m.length > 1))].sort((a, b) => b.length - a.length)
  if (!wanted.length) return [text]
  // A mail breaks its lines where it likes, so a space in the words fits any white space in the letter.
  const re = new RegExp(`(${wanted.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|')})`)
  const out: string[] = []
  let rest = text
  for (let i = 0; i < 40; i++) {
    const hit = re.exec(rest)
    if (!hit) break
    out.push(rest.slice(0, hit.index), hit[0])
    rest = rest.slice(hit.index + hit[0].length)
  }
  return [...out, rest]
}

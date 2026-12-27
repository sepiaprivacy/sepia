// Whose morning is it? The app reports its time zone when it is opened; until it has, the main zone of the person's
// state or country is used. Everything about days in the update emails goes through here, so "today" is their day.

const cache = new Map<string, Intl.DateTimeFormat>()
const parts = (tz: string) => {
  let f = cache.get(tz)
  if (!f) cache.set(tz, (f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })))
  return f
}

/** A real IANA zone name. Offsets ("+02:00") are refused: they are wrong half the year. */
export function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(name)) return false
  try {
    parts(name)
    return true
  } catch {
    return false
  }
}

/** The main zone of each US state: where most of its people live. */
const STATES: Record<string, string> = Object.fromEntries(
  Object.entries({
    'America/New_York': 'CT DC DE FL GA IN KY MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV',
    'America/Chicago': 'AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI',
    'America/Denver': 'CO ID MT NM UT WY',
    'America/Phoenix': 'AZ',
    'America/Los_Angeles': 'CA NV OR WA',
    'America/Anchorage': 'AK',
    'Pacific/Honolulu': 'HI',
    'America/Puerto_Rico': 'PR VI',
  }).flatMap(([zone, states]) => states.split(' ').map((s) => [s, zone])),
)
const NAMES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID',
  illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO',
  montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
}

export interface Place {
  timeZone: string | null
  jurisdiction: string | null
  region: string | null
  country?: string | null
}

/** The zone to use, and whether the app reported it. */
export function zoneOf(p: Place): { name: string; known: boolean } {
  if (p.timeZone && isTimeZone(p.timeZone)) return { name: p.timeZone, known: true }
  const state = p.region?.trim() ?? ''
  const code = NAMES[state.toLowerCase()] ?? state.toUpperCase()
  const j = p.jurisdiction ?? ''
  const guess =
    j === 'uk' ? 'Europe/London'
    : j === 'eu' ? 'Europe/Berlin'
    : j === 'canada' ? 'America/Toronto'
    : (STATES[code] ?? STATES[j.replace(/^us-/, '').toUpperCase()] ?? 'America/New_York')
  return { name: guess, known: false }
}

export interface LocalTime {
  /** YYYY-MM-DD. */
  day: string
  hour: number
  /** 0 Sunday … 6 Saturday. */
  weekday: number
}

export function localTime(at: number, tz: string): LocalTime {
  const p = Object.fromEntries(parts(tz).formatToParts(at).map((x) => [x.type, x.value]))
  const day = `${p.year}-${p.month}-${p.day}`
  return { day, hour: Number(p.hour), weekday: weekdayOf(day) }
}

/** Calendar days, without a clock: noon UTC of that date, so no daylight saving change can shift it. */
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`)
export const weekdayOf = (day: string): number => new Date(noon(day)).getUTCDay()
export const addDays = (day: string, n: number): string => new Date(noon(day) + n * 86_400_000).toISOString().slice(0, 10)
export const daysBetween = (from: string, to: string): number => Math.round((noon(to) - noon(from)) / 86_400_000)

/** "February 9", with the year only when it is another one. */
export function dayName(day: string, today: string): string {
  return new Date(noon(day)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) })
}

/** "February 9, 2027 at 8:14 AM EST": for security email, with the zone written out. */
export function clockTime(at: number, tz: string | null): string {
  const d = new Date(at)
  const zone = tz ?? 'UTC'
  return `${d.toLocaleDateString('en-US', { timeZone: zone, year: 'numeric', month: 'long', day: 'numeric' })} at ${d.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}`
}

import type { SearchHintsInput } from '@sepia/contracts'
import { AddEmailInput } from '@sepia/contracts'
import { validBirthDate, type PersonalFieldId } from '@sepia/core'

// One detail at a time: what a field takes, and what is saved of it. The questions on Home and the page "Your information" both use it.

/** "03/14/1988" or "1988-03-14" -> "1988-03-14"; null when it is not a real date of birth. */
export function parseBirthDate(input: string): string | null {
  const s = input.trim()
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const iso = us ? `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}` : s
  return validBirthDate(iso) ? iso : null
}

export type DetailField = 'birthYear' | 'birthDate' | 'pastCities' | 'relatives' | 'otherNames' | 'phones' | 'emails'
export const isDetail = (f: PersonalFieldId): f is DetailField => ['birthYear', 'birthDate', 'pastCities', 'relatives', 'otherNames', 'phones', 'emails'].includes(f)

interface Takes {
  label: string
  placeholder: string
  wrong: string
  ok: (v: string) => boolean
  numbers?: 'number-pad' | 'numbers-and-punctuation' | 'phone-pad' | 'email-address'
  max?: number
}
export const TAKES: Record<DetailField, Takes> = {
  birthYear: { label: 'Birth year', placeholder: '1988', wrong: 'Four digits, like 1988.', ok: (v) => /^(19|20)\d{2}$/.test(v), numbers: 'number-pad', max: 4 },
  birthDate: { label: 'Date of birth', placeholder: 'MM/DD/YYYY', wrong: 'Use MM/DD/YYYY, like 03/14/1988.', ok: (v) => !!parseBirthDate(v), numbers: 'numbers-and-punctuation', max: 10 },
  pastCities: { label: 'City and state', placeholder: 'Portland, OR', wrong: 'A city, and its state after a comma.', ok: (v) => v.length >= 2 },
  relatives: { label: 'Their name', placeholder: 'First and last name', wrong: 'A name has at least two letters.', ok: (v) => v.length >= 2 },
  otherNames: { label: 'Another name', placeholder: 'First and last name', wrong: 'A name has at least two letters.', ok: (v) => v.length >= 2 },
  phones: { label: 'Phone number', placeholder: '(916) 555-0142', wrong: 'A phone number has at least seven digits.', ok: (v) => v.replace(/\D/g, '').length >= 7, numbers: 'phone-pad' },
  emails: { label: 'Email address', placeholder: 'name@example.com', wrong: 'This is not a whole email address.', ok: (v) => AddEmailInput.safeParse({ address: v }).success, numbers: 'email-address' },
}

type City = NonNullable<NonNullable<SearchHintsInput['pastCities']>[number]>
export function cityOf(v: string): City {
  const [city, ...region] = v.split(',').map((x) => x.trim())
  return { city: city!, ...(region.length && region[0] ? { region: region.join(', ') } : {}) }
}
const cityText = (c: City) => (c.region ? `${c.city}, ${c.region}` : c.city)

/** Puts `value` in the place of `old`, or at the end of the list. The same one twice is kept once. */
function put(list: readonly string[], value: string, old: string | null): string[] {
  const at = old === null ? -1 : list.indexOf(old)
  const next = at < 0 ? [...list, value] : list.map((x, i) => (i === at ? value : x))
  return [...new Set(next)]
}

/** What to send to save one detail beside those that are there already. `old`: the one it replaces. */
export function hintsWith(now: SearchHintsInput, field: Exclude<DetailField, 'emails'>, value: string, old: string | null = null): SearchHintsInput {
  const v = value.trim().replace(/\s+/g, ' ')
  if (field === 'birthYear') return { birthYear: Number(v), ...(now.birthDate && !now.birthDate.startsWith(v) ? { birthDate: null } : {}) }
  if (field === 'birthDate') {
    const iso = parseBirthDate(v)!
    return { birthDate: iso, birthYear: Number(iso.slice(0, 4)) }
  }
  if (field === 'pastCities') return { pastCities: put((now.pastCities ?? []).map(cityText), v, old).map(cityOf) }
  return { [field]: put(now[field] ?? [], v, old) }
}

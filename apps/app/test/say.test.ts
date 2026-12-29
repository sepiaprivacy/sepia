import { describe, expect, it } from 'vitest'
import { around, cutAtMarks, day, Day, listed, num, onDay } from '../src/lib/say'
import { cityOf, hintsWith, parseBirthDate, TAKES } from '../src/profile/save'

const now = new Date(2026, 11, 28, 15).getTime()
const back = (days: number) => now - days * 86_400_000

describe('words for numbers and days', () => {
  it('writes out what is ten or less', () => expect([num(0), num(3), num(10), num(11), num(1204)]).toEqual(['no', 'three', 'ten', '11', '1,204']))
  it('names a day the way somebody would', () => {
    expect([day(now, now), day(back(1), now), Day(back(3), now), onDay(back(3), now), onDay(back(20), now), onDay(back(1), now)]).toEqual(['today', 'yesterday', 'Friday', 'on Friday', 'on December 8', 'yesterday'])
    expect(day(back(400), now)).toContain('2025')
  })
  it('does not promise a day for what is planned roughly', () => expect([around(now + 70 * 86_400_000, now), around(back(1), now)]).toEqual(['around March 8', 'soon']))
  it('lists', () => expect([listed([]), listed(['a']), listed(['a', 'b', 'c'])]).toEqual(['', 'a', 'a, b and c']))
})

describe('the words of a letter we rely on', () => {
  it('are found also where the mail breaks its line inside them, and every letter stays', () => {
    const text = 'Hello,\nThe records\nwe held were deleted. Bye'
    const cut = cutAtMarks(text, ['The records we held were deleted'])
    expect(cut[1]).toBe('The records\nwe held were deleted')
    expect(cut.join('')).toBe(text)
  })
  it('takes the words as words, whatever is in them', () => {
    expect(cutAtMarks('a (b) c', ['(b)'])).toEqual(['a ', '(b)', ' c'])
    expect(cutAtMarks('abc', ['x', ''])).toEqual(['abc'])
  })
})

describe('one detail at a time', () => {
  it('adds to what is there, changes the one that was meant, and keeps the rest', () => {
    const hints = { phones: ['(916) 555-0142'], pastCities: [{ city: 'Reno', region: 'NV' }] }
    expect(hintsWith(hints, 'phones', ' (775) 555-0110 ')).toEqual({ phones: ['(916) 555-0142', '(775) 555-0110'] })
    expect(hintsWith(hints, 'phones', '(775) 555-0110', '(916) 555-0142')).toEqual({ phones: ['(775) 555-0110'] })
    expect(hintsWith(hints, 'pastCities', 'Elko, NV')).toEqual({ pastCities: [{ city: 'Reno', region: 'NV' }, { city: 'Elko', region: 'NV' }] })
    expect(hintsWith(hints, 'pastCities', 'Reno, NV')).toEqual({ pastCities: [{ city: 'Reno', region: 'NV' }] })
  })
  it('keeps birth year and date of birth in step', () => {
    expect(hintsWith({}, 'birthDate', '03/14/1984')).toEqual({ birthDate: '1984-03-14', birthYear: 1984 })
    expect(hintsWith({ birthDate: '1984-03-14' }, 'birthYear', '1985')).toEqual({ birthYear: 1985, birthDate: null })
  })
  it('refuses what cannot be right', () => {
    expect([TAKES.birthYear.ok('84'), TAKES.birthYear.ok('1984'), TAKES.birthDate.ok('02/30/1984'), TAKES.phones.ok('555'), TAKES.emails.ok('a@b')]).toEqual([false, true, false, false, false])
    expect(parseBirthDate('1984-03-14')).toBe('1984-03-14')
    expect(cityOf('Portland')).toEqual({ city: 'Portland' })
  })
})

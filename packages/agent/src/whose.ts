// Whose is it? A listing's page names relatives, neighbours and namesakes beside its person, with their own ages, cities and
// phone numbers. This keeps of each line only what is clearly the person's. Whatever may be somebody else's is left out: a
// missing detail means one more question to the person, a stranger's detail means a wrong "this is you".

import { nameParts, normalizeText, toStateCode } from '@sepia/core'

/** Words that begin a list of other people, or say what somebody is to the person. */
export const KIN = /\b(?:relatives?|related to|famil(?:y|ies)|associates?|associated with|neighbou?rs?|spouse|wife|husband|married to|partner|mother|father|parents?|son|daughter|children|sister|brother|siblings?|roommates?|house-?mates?|households?(?: members?)?|connections?|(?:may|might) (?:also )?know|others? (?:named|with|at|in|living|people|residents?|occupants?)|(?:co-?|current |past |previous |former )?(?:residents|occupants)|associated (?:people|persons?)|acquaintances?|colleagues?|co-?workers?|people (?:named|with|also|living))\b/i

const UP = "\\p{Lu}[\\p{L}.'’-]*"
/** "Dana Brockway", "Dana M. Brockway": two to four words with capitals and nothing else. */
const NAME_ONLY = new RegExp(`^\\s*${UP}(?:\\s+${UP}){1,3}\\s*$`, 'u')
/** A name with an age right behind it: how a list shows one person. */
const NAME_AND_AGE = new RegExp(`^\\W*(${UP}(?:\\s+${UP}){1,3}),?\\s*\\(?(?:age[d:]?\\s*)?\\d{2,3}\\b(?!\\s*[-.)]?\\s*\\d{3})`, 'u')
const AGE_ALONE = /^\W*(?:age[d:]?\s*)?\d{2,3}(?:\s*(?:years? old|yrs? old|yo))?\W*$/i
/** The start of a part of the page about its person. "Lives in" and "Age" are not here: a relative's card has them too. */
const SECTION = /^\W*(?:(?:current|previous|past|prior|former|known|other|all|possible)\s+)*(?:phones?|phone numbers?|address(?:es)?|address history|locations?|cities|places lived|contact (?:info|information|details)|emails?|email address(?:es)?|also known as|alias(?:es)?|other names?)\b/i
const SECTION_WORD = /\b(?:phones?|numbers?|address(?:es)?|locations?|cities|places|contact|emails?|details|information|records?|lives|lived)\b/i
/** Capitalised words of a page that are no first name. */
const NO_NAME = /^(?:about|the|view|see|mr|mrs|ms|dr|all|more|other|search|find|for|of|in|from|name|surname|last|also|known|as|contact|phone|address|age|lives|lived|report|records?|details|information|public|personal|background|summary|profile|full|current|previous|past|possible|possibly|north|south|east|west|new|old)$/i
const PLACE = /,\s*[A-Z]{2}\b/

// A name needs no heading and no age to be somebody else's: "Pat Miller, Boise, ID". What looks like one is taken for one, unless its
// words say that it is a place, a street or a label of the page. "Carson Wells" may be either: then what follows is unclear, not theirs.
/** Two to four words with capitals in a row. Two spaces, a comma or a dash end it. */
const WORDS = new RegExp(`(?<![\\p{L}\\p{N}'’-])${UP}(?:[ \\u00a0]${UP}){1,3}(?![\\p{L}\\p{N}])`, 'gu')
/** "Miller, Pat" where a line begins, and nothing or a detail after it. "Boise, Meridian, Nampa" is a list. */
const LAST_FIRST = new RegExp(`^\\W*(${UP}), (${UP}(?: \\p{Lu}\\.?)?)(?=\\s*$|\\s{2}|\\s*[\\d(–—;|•-]|\\s+age\\b)`, 'u')
/** "Dana (70)", "Dana, 70": a first name with an age. */
const FIRST_AND_AGE = new RegExp(`^\\W*(${UP}),?\\s*(?:\\(\\s*(?:age[d:]?\\s*)?\\d{2,3}\\s*\\)|(?:age[d:]?\\s*)?\\d{2,3}(?=\\s*(?:$|,|years?\\b|yrs?\\b)))`, 'u')
/** Words a place begins with, and words that are in the name of one. Surnames such as Hill, Lane and Park are not here. */
const PLACE_BEGINS = /^(?:san|santa|los|las|new|fort|ft|mount|mt|north|south|east|west|lake|port|cape|palm|palos|rancho|saint|st|upper|lower|grand|united)\.?$/i
const PLACE_HAS = /^(?:city|town|township|village|county|parish|borough|beach|heights|springs|falls|rapids|estates|harbou?r|island|states|valley|creek|gardens|junction)$/i
/** "Boise Idaho", "Nevada Reno", "New Mexico". People are called Washington, Georgia and Ma, too. */
const isState = (word: string) => (word.length === 2 ? word === word.toUpperCase() && !!toStateCode(word) : !!toStateCode(word) && !/^(?:washington|virginia|georgia|montana)$/i.test(word))
const isPlace = (words: readonly string[]) => PLACE_BEGINS.test(words[0]!) || words.slice(1).some((w) => PLACE_HAS.test(w)) || !!toStateCode(words.join(' ')) || words.some(isState) || (words.length > 2 && !!toStateCode(words.slice(-2).join(' ')))
const STREET = /^(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|ct|pl|hwy|highway|pkwy|parkway|cir|circle|ter|terrace|trl|trail)\.?$/i
/** A house number right before the words. A phone number is none. */
const HOUSE = /(?:^|[\s,;:])(?<!\d{3}[\s.-])\d{1,6}[A-Za-z]?\s+$/
/** Words of reports, forms and firms. A run of capitals ends at one. */
const PAGE_WORD = /^(?:about|the|view|see|all|more|other|search|find|for|of|in|from|surname|last|also|known|as|contact|age[ds]?|lives|lived|living|reports?|records?|details|information|info|public|personal|background|summary|full|current|previous|past|prior|former|possible|possibly|an?|and|or|to|by|on|at|with|is|was|has|had|no|not|yes|none|your|you|we|our|this|that|his|her|their|here|now|get|open|show|hide|click|read|learn|start|continue|next|back|home|menu|log|login|sign|remove|removal|delete|opt|out|privacy|policy|terms|rights|reserved|copyright|names?|numbers?|phones?|cell|mobile|wireless|landline|voip|address(?:es)?|emails?|locations?|cities|places?|residences?|aliases|alias|aka|maiden|married|divorced|male|female|gender|born|birth|date|years?|months?|since|until|zip|code|area|time|zone|updated|results?|found|match(?:es)?|listings?|people|persons?|social|media|networks?|profiles?|photos?|videos?|employment|employers?|jobs?|works?|worked|occupation|education|schools?|university|college|degree|company|business(?:es)?|corp|inc|llc|ltd|services?|property|properties|owner|owned|value|criminal|arrest|traffic|marriage|divorce|bankruptcy|bankruptcies|licen[cs]es?|voter|registration|assets?|history|checks?|data|index|directory|overview|biography|facts|frequently|asked|questions?|unknown|available|maps?|directions|primary|estimated|income|net|worth|political|party|republican|democrat(?:ic)?|ethnicity|ethnic|race|religion|languages?|marital|status|vehicles?|hometown|nationality|real|estate|credit|score|reverse|lookup|premium|membership|download|share|print|save|unit|apt|suite|box|po)$/i

const holds = (text: string, value: string) => ` ${text} `.includes(` ${value} `)

/**
 * The lines with only what is the person's in each. Lines and their numbers stay as they are, so an empty one held nothing of theirs.
 * `name`: as the page shows it. `own`: every name known to be the person's. `others`: names known to be somebody else's.
 */
export function theirPart(lines: readonly string[], name: string, own: readonly string[], others: readonly string[]): string[] {
  const shown = nameParts(name)
  if (!shown) return lines.map(() => '')
  const mine = [shown, ...own.map(nameParts).filter((p) => !!p)]
  const said = mine.map((p) => ({ first: normalizeText(p.typed.first), last: normalizeText(p.typed.last) }))
  const firsts = new Set(mine.flatMap((p) => [p.first, normalizeText(p.typed.first), ...p.middle].flatMap((x) => x.split(' '))))
  const namesThem = (line: string) => {
    const t = normalizeText(line)
    return said.some(({ first, last }) => holds(t, `${first} ${last}`) || holds(t, `${last} ${first}`) || new RegExp(`\\b${first}(?: [a-z]+){1,2} ${last}\\b`).test(t))
  }
  const surnames = [...new Set(mine.map((p) => p.typed.last))].map((s) => s.replace(/[^\p{L}\p{N}]+/gu, '[^\\p{L}\\p{N}]+'))
  const kinsman = new RegExp(`\\b(${UP})\\s+(?:${UP}\\s+)?(?:${surnames.join('|')})\\b(?!\\s+(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Ct|Court|Way|Pl|Place|Hwy)\\b)`, 'gu')
  // One they share their whole name with cannot be told apart by it.
  const strange = others.filter((o) => ![name, ...own].some((n) => normalizeText(n) === normalizeText(o))).map((o) => new RegExp(`\\b${o.trim().replace(/[^\p{L}\p{N}]+/gu, '[^\\p{L}\\p{N}]+')}\\b`, 'iu'))

  /** The person's own names, taken out of a line letter by letter, so what is left can be read for others and stands where it stood. */
  const SUFFIX = '(?:,?\\s+(?:Jr|Sr|II|III|IV)\\b\\.?)?'
  const typed = mine.map((p) => [p.typed.first, p.typed.last].map((x) => x.replace(/[^\p{L}\p{N}]+/gu, '[^\\p{L}\\p{N}]+')) as [string, string])
  const ownNames = typed.map(([f, l]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${f}(?:\\s+[\\p{L}.'’-]+){0,2}?\\s+${l}|${l},\\s*${f}(?:\\s+\\p{L}\\b\\.?)?)(?![\\p{L}\\p{N}])${SUFFIX}`, 'giu'))
  const withoutOwn = (line: string) => ownNames.reduce((l, re) => l.replace(re, (m) => '#'.repeat(m.length)), line)

  /** Where a name begins that is not the person's, or words that may be one. -1: there is none. */
  const nameAt = (whole: string): number => {
    const line = withoutOwn(whole)
    const last = LAST_FIRST.exec(line)
    if (last && !toStateCode(last[2]) && ![last[1]!, ...last[2]!.split(' ')].some((w) => PAGE_WORD.test(w))) return line.indexOf(last[1]!)
    const alone = FIRST_AND_AGE.exec(line)?.[1]
    if (alone && !firsts.has(normalizeText(alone)) && !PAGE_WORD.test(alone) && !STREET.test(alone)) return line.indexOf(alone)
    for (const m of line.matchAll(WORDS)) {
      let at = m.index
      const runs: { at: number; words: string[] }[] = [{ at, words: [] }]
      for (const w of m[0].split(/[ \u00a0]/)) {
        if (PAGE_WORD.test(w)) runs.push({ at: at + w.length + 1, words: [] })
        else runs.at(-1)!.words.push(w)
        at += w.length + 1
      }
      for (const run of runs.filter((x) => x.words.length > 1)) {
        const after = line.slice(run.at + run.words.join(' ').length)
        // "Las Vegas, NV" is a city. "Pat Miller Boise, ID" is none, or none that can be told.
        const beforeState = run.words.length === 2 && !!toStateCode(/^,\s*([A-Z]{2}|\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)?)(?![\p{L}])/u.exec(after)?.[1])
        const street = HOUSE.test(line.slice(0, run.at)) || run.words.slice(1).some((w) => STREET.test(w))
        if (!beforeState && !street && !isPlace(run.words)) return run.at
      }
    }
    return -1
  }

  /** Where in the line somebody else begins. -1: nobody does. */
  const otherAt = (line: string, next: string, named: number): number => {
    // What the page calls the person by is not somebody else.
    if (/^\W*(?:also known as|a\.?k\.?a\b|alias|other names?|formerly|maiden name)/i.test(line)) return KIN.exec(line)?.index ?? -1
    const at = [named, KIN.exec(line)?.index ?? -1, ...strange.map((re) => re.exec(line)?.index ?? -1)]
    for (const m of line.matchAll(kinsman)) if (!NO_NAME.test(m[1]!) && !firsts.has(normalizeText(m[1]!))) at.push(m.index)
    const card = NAME_AND_AGE.exec(line)?.[1] ?? (NAME_ONLY.test(line) && AGE_ALONE.test(next) ? line : null)
    if (card && !namesThem(card) && !card.trim().split(/\s+/).some((w) => NO_NAME.test(w))) at.push(0)
    const found = at.filter((i) => i >= 0)
    return found.length ? Math.min(...found) : -1
  }

  /** `list`: names of others and nothing about them so far, so what follows is told by its own label. `others`: until the page names the person again. */
  let now: 'before' | 'theirs' | 'list' | 'others' = 'before'
  let listed = 0
  /** Below a heading "Also known as": names of the person, one on each line. */
  let also = false
  return lines.map((line, i) => {
    if (!line.trim()) return ''
    if (now === 'theirs' && also && NAME_ONLY.test(line) && !SECTION.test(line)) return line
    also = /^\W*(?:also known as|also seen as|also goes by|a\.?k\.?a\.?|alias(?:es)?|other names?|maiden name|formerly(?: known as)?)\W*$/i.test(line)
    const next = lines.slice(i + 1).find((l) => l.trim()) ?? ''
    if (now === 'before') {
      if (!namesThem(line) && normalizeText(line) !== normalizeText(name)) return ''
      now = 'theirs'
    } else if (now === 'list') {
      if (NAME_ONLY.test(line) && !SECTION.test(line)) {
        listed++
        return ''
      }
      now = listed > 1 && SECTION.test(line) ? 'theirs' : 'others'
    }
    // "Jordan Brockway's phone numbers". The name alone is not enough: a parent can have the same.
    if (now === 'others' && namesThem(line) && SECTION_WORD.test(line) && !NAME_AND_AGE.test(line)) now = 'theirs'
    if (now === 'others') return ''

    const named = nameAt(line)
    const at = otherAt(line, next, named)
    if (at < 0) return line
    const kin = KIN.exec(line.slice(at))
    const rest = kin?.index === 0 ? line.slice(at + kin[0].length).replace(/^[\s:.–-]+/, '') : line.slice(at)
    const people = rest.split(/[,;•|&]|\band\b/).filter((x) => x.trim())
    if (people.every((x) => NAME_ONLY.test(x) || /^\s*(?:none|nobody)\s*$/i.test(x))) {
      now = 'list'
      // A row of the page with its names in it is over at its end: a label after it begins the next row.
      listed = kin?.index === 0 && people.length ? 2 : people.length
    } else if (named >= 0 || /\d/.test(rest) || PLACE.test(rest) || people.some((x) => new RegExp(`${UP}\\s+${UP}`, 'u').test(x))) now = 'others'
    // "Lives in Reno, NV with Pat Miller" says whose the city is. "(208) 555-0100 Pat Miller" and "Boise, ID (mother)" do not.
    const before = line.slice(0, at)
    if (SECTION_WORD.test(before) || /\bage\b/i.test(before) || namesThem(before) || (named !== at && new RegExp(`${UP}\\s+${UP}`, 'u').test(rest))) return before
    if (/\d/.test(before) || PLACE.test(before)) now = 'others'
    return ''
  })
}

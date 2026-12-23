// Words about a person, for whoever reads them. Cards and match reasons are written to the person ("your city", "is this
// you?"). A dependent has no login: the adult who manages them reads the card, so there it must name the dependent, or
// a parent is asked whether a child's listing is their own.

const RULES: [RegExp, (name: string) => string][] = [
  [/^Found you on /, (n) => `Found ${n} on `],
  [/^Is this you on /, (n) => `Is this ${n} on `],
  [/^Remove your /, (n) => `Remove ${n}'s `],
  [/\bIf it is you, /g, (n) => `If it is ${n}, `],
  [/ remove you without your /, (n) => ` remove ${n} without their `],
  [/\bLists your /g, (n) => `Lists ${n}'s `],
  [/ but not your city\b/g, () => ' but not the city'],
  [/\bLists a city you lived in\b/g, (n) => `Lists a city ${n} lived in`],
  [/ your own record\b/g, (n) => ` ${n}'s own record`],
  [/ on your record\b/g, (n) => ` on ${n}'s record`],
  [/ with your listing\b/g, (n) => ` with ${n}'s listing`],
  [/ your full date of birth\b/g, (n) => ` ${n}'s full date of birth`],
  [/ your age\b/g, (n) => ` ${n}'s age`],
  [/ your birth year\b/g, (n) => ` ${n}'s birth year`],
  [/\bYour birth year\b/g, (n) => `${n}'s birth year`],
  [/ is close to yours\b/g, (n) => ` is close to ${n}'s`],
  [/ is not yours\b/g, (n) => ` is not ${n}'s`],
  [/ is not exactly yours\. If you go by it, add it to your other names\./g, (n) => ` is not exactly ${n}'s. If ${n} goes by it, add it to the other names.`],
  [/ one of your /g, (n) => ` one of ${n}'s `],
  [/ another listing of yours\b/g, (n) => ` another listing of ${n}'s`],
  [/ tells you apart /g, (n) => ` tells ${n} apart `],
  [/ sure it is you\b/g, (n) => ` sure it is ${n}`],
  [/ you said is not you\b/g, (n) => ` you said is not ${n}`],
  [/ this listing is not you\b/g, (n) => ` this listing is not ${n}`],
  [/ record is yours\b/g, (n) => ` record is ${n}'s`],
  [/; you are a /g, (n) => `; ${n} is a `],
]

/** A sentence written to the person, turned to name them. `name` null (their own profile): unchanged. */
export function aboutThem(text: string, name: string | null): string {
  if (!name) return text
  // A function, so a "$" in a name is never read as a replacement pattern.
  return RULES.reduce((t, [find, put]) => t.replace(find, () => put(name)), text)
}

/** Advice to add a birth year, once it is there: a card or a reason written before must not go on asking for it. */
export const ASKS_BIRTH_YEAR = ' Your birth year would settle it.'
export const withoutBirthYearAsk = (text: string): string => text.replace(ASKS_BIRTH_YEAR, '')

/** A dependent's first name, for `aboutThem`. Null on a person's own profile. */
export const dependentName = (profileId: string, legalName: string | null | undefined): string | null => (profileId.startsWith('prf_') ? (legalName?.trim().split(/\s+/)[0] || null) : null)

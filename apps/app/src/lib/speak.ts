/**
 * How a short label sounds. Labels are drawn in capitals and shortened to fit ("DUE IN 7D →"), and iOS reads out what is
 * drawn: "D-U-E in 7 D, rightwards arrow". VoiceOver gets the words instead.
 */
export function spoken(text: string): string {
  const unit = { m: 'minute', h: 'hour', d: 'day' } as const
  return text
    .replace(/\b(\d+)([mhd])\b/g, (_, n: string, u: keyof typeof unit) => `${n} ${unit[u]}${n === '1' ? '' : 's'}`)
    .replace(/\s*[→←↓↑]\s*/g, ' ')
    .replace(/\s+·\s+/g, ', ')
    // A sentence that ends in "LLC." or a question mark needs no second stop before the next one.
    .replace(/([.?!])\.(?=\s|$)/g, '$1')
    .trim()
}

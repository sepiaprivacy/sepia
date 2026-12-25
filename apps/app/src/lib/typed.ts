/**
 * What a text field reported and the app has not answered yet, oldest first. The app answers every key with the value to
 * show. On a phone that answer arrives after the next key was already pressed, so a value the field itself reported is an
 * echo, however late, and only any other value is a change to write into it (a saved name that finished loading, a field
 * that was cleared, a code put in capitals).
 */
export function createEchoes(initial: string) {
  let shown = initial
  let waiting: string[] = []
  return {
    typed(text: string) {
      shown = text
      waiting.push(text)
      // A field whose owner never answers must not grow this for ever.
      if (waiting.length > 200) waiting = waiting.slice(-100)
    },
    /** The app says the field holds `value`. True: write it, the field does not show it. */
    mustWrite(value: string): boolean {
      const at = waiting.lastIndexOf(value)
      if (at >= 0) {
        waiting = waiting.slice(at + 1)
        return false
      }
      if (value === shown) return false
      shown = value
      waiting = []
      return true
    },
  }
}

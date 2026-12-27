/** How much of a view the keyboard covers, both measured from the top of the screen. */
export function covered(view: { top: number; height: number }, keyboardTop: number): number {
  return Math.max(0, Math.round(view.top + view.height - keyboardTop))
}

/** Room kept under a field while somebody types: its help or error line, and the start of what comes next. */
export const FIELD_ROOM = 72

/**
 * How far a page must scroll so that a field has room under it, both measured from the top of the screen. The system stops
 * once the field itself is in sight, right at the keyboard, and the words and the button under it stay hidden. Never so
 * far that the top of the field leaves the page. Below zero: it stands above what is shown, so the page goes back up.
 */
export function revealBy(field: { top: number; height: number }, page: { top: number; height: number }, room = FIELD_ROOM): number {
  if (field.top < page.top) return Math.round(field.top - page.top - 32)
  const over = field.top + field.height + room - (page.top + page.height)
  return Math.max(0, Math.round(Math.min(over, field.top - page.top - 32)))
}

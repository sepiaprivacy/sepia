/** How much of a view the keyboard covers, both measured from the top of the screen. */
export function covered(view: { top: number; height: number }, keyboardTop: number): number {
  return Math.max(0, Math.round(view.top + view.height - keyboardTop))
}

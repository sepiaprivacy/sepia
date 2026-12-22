export * from './laws.ts'
export * from './types.ts'
export * from './machine.ts'
export * from './letters.ts'
export * from './forms.ts'
export * from './mail.ts'
export * from './match.ts'
export * from './fields.ts'

/** A request reference: short, unguessable, and easy to spot in a subject line. */
export function newRef(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  return 'req-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

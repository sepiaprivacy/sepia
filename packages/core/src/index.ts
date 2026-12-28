export * from './laws.ts'
export * from './types.ts'
export * from './machine.ts'
export * from './letters.ts'
export * from './forms.ts'
export * from './mail.ts'
export * from './match.ts'
export * from './frontier.ts'
export * from './web-query.ts'
export * from './fields.ts'
export * from './words.ts'

/**
 * A request reference: unguessable, and easy to spot in a subject line. 64 random bits, because the reference is
 * unique across all customers (it is the key of the request) and a clash would silently drop a request.
 */
export function newRef(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return 'req-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
export * from './device.ts'
export * from './plan.ts'
export * from './playbook.ts'
export * from './form-recipe.ts'
export * from './approach.ts'

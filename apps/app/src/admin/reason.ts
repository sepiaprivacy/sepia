import { AdminReasonInput } from '@sepia/contracts'

export const REASON_HELP = 'A few words or a ticket number. It is kept for good, so no name and no address.'
/** The server's own rule, asked before anything is sent. */
export const reasonProblem = (reason: string): boolean => !AdminReasonInput.safeParse({ reason }).success

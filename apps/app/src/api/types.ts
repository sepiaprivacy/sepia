import type { AuthorizeInput, CreateHouseholdInput, Dashboard, DependentInput, Household, InviteInput, Me, ProfileInput, PushTokenInput, RequestDetail, Task } from '@sepia/contracts'
import type { z } from 'zod'

export type { ActivityItem, Dashboard, Group, Household, HouseholdMember, HouseholdRole, KnownEmail, Me, OnboardingStep, RequestDetail, RequestRow, Task, Totals } from '@sepia/contracts'

export type Customer = NonNullable<Me['customer']>

/** Everything the app asks of the API. Both the HTTP client and the mock implement it. */
export interface Api {
  me(): Promise<Me>
  saveProfile(input: ProfileInput): Promise<Me>
  addEmail(address: string): Promise<Me>
  authorize(input: z.infer<typeof AuthorizeInput>): Promise<Me>
  approveFirstLetters(): Promise<Me>
  dashboard(): Promise<Dashboard>
  request(ref: string): Promise<RequestDetail>
  resolveTask(id: string, answer?: string): Promise<Task>
  pauseAgent(): Promise<void>
  resumeAgent(): Promise<void>
  runAgent(): Promise<void>
  pushToken(input: z.infer<typeof PushTokenInput>): Promise<void>

  // Households (cloud/dev only). These act on the signed-in user, never on the active profile.
  household(): Promise<Household | null>
  createHousehold(input: z.infer<typeof CreateHouseholdInput>): Promise<Household>
  invite(input: z.input<typeof InviteInput>): Promise<Household>
  revokeInvite(profileId: string): Promise<Household>
  acceptInvite(token: string): Promise<Household>
  addDependent(input: z.infer<typeof DependentInput>): Promise<Household>
  /** Household, or null when you removed yourself. */
  removeMember(profileId: string): Promise<Household | null>
  leaveHousehold(): Promise<null>
}

/** Error codes the API returns as `{ error: code, message }`. */
export type ApiErrorCode =
  | 'unauthorized'
  | 'profile_forbidden'
  | 'forbidden'
  | 'no_household'
  | 'not_found'
  | 'invalid_invite'
  | 'not_available_in_self_mode'
  | 'already_in_household'
  | 'seats_full'
  | 'already_invited'
  | 'owner_cannot_leave'
  | 'invite_expired'
  | 'rate_limited'
  | 'invalid_input'

/** What we tell people for each code; the server's own message is the fallback. */
const FRIENDLY: Record<ApiErrorCode, string> = {
  unauthorized: 'Your session has ended. Sign in again to continue.',
  profile_forbidden: "You can't open that profile. Only dependents you manage can be opened.",
  forbidden: 'Only the household owner or an admin can do that.',
  no_household: "You're not in a household yet.",
  not_found: "We couldn't find that. It may have been removed.",
  invalid_invite: 'This invite link is not valid. Ask the person who invited you to send a new one.',
  not_available_in_self_mode: 'Families are not available when you run Sepia yourself.',
  already_in_household: "You're already in a household. Leave it first to join another.",
  seats_full: 'Every seat on your plan is taken. Remove someone or revoke a pending invite first.',
  already_invited: 'That person already has an invite or is already a member.',
  owner_cannot_leave: "As the owner you can leave once everyone else has been removed and pending invites are revoked.",
  invite_expired: 'This invite has expired. Ask the person who invited you to send a new one.',
  rate_limited: "That's a lot of requests in a short time. Wait a minute and try again.",
  invalid_input: "Something in that wasn't quite right. Check it and try again.",
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: ApiErrorCode | string | null = null,
  ) {
    super(code && code in FRIENDLY ? FRIENDLY[code as ApiErrorCode] : message)
    this.name = 'ApiError'
  }
  get unauthorized() {
    return this.status === 401
  }
  get forbidden() {
    return this.status === 403
  }
}

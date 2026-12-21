import type { AuthorizeInput, Dashboard, Me, ProfileInput, PushTokenInput, RequestDetail, Task } from '@brokerhub/contracts'
import type { z } from 'zod'

export type { ActivityItem, Dashboard, Group, KnownEmail, Me, OnboardingStep, RequestDetail, RequestRow, Task, Totals } from '@brokerhub/contracts'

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
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
  get unauthorized() {
    return this.status === 401
  }
}

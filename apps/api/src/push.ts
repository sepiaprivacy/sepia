// Expo push notifications for new "Needs you" tasks. No tokens, no request. Tokens Expo reports as
// DeviceNotRegistered are removed.
//
// A notification passes through Expo and then Apple or Google, and shows on a lock screen. So it carries no personal
// data: the same fixed words for every task, plus the task's id, kind and request reference (a random code) so the
// app can open the right card. What
// the task says is read in the app, after sign-in. A device is notified only while the sign-in session that
// registered it exists (the store filters on it), so signing out ends notifications on that device.

import type { Task } from '@sepia/contracts'
import type { AppStore } from '@sepia/db'
import type { Logger } from './log.ts'

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
/** The whole visible text of every notification. Never the task's own title or body. */
export const PUSH_TITLE = 'Sepia needs you'
export const PUSH_BODY = 'Your agent has a question. Open Sepia to answer.'
const isExpoToken = (t: string) => /^Expo(nent)?PushToken\[.+\]$/.test(t)

export interface Push {
  notifyTask(userId: string, task: Task): Promise<{ sent: number }>
}

export function createPush(deps: { store: () => AppStore; log: Logger; fetch?: typeof fetch }): Push {
  const doFetch = deps.fetch ?? fetch
  return {
    async notifyTask(userId, task) {
      const tokens = (await deps.store().listPushTokens(userId)).map((t) => t.token).filter(isExpoToken)
      if (!tokens.length) return { sent: 0 }
      const messages = tokens.map((to) => ({ to, title: PUSH_TITLE, body: PUSH_BODY, sound: 'default', data: { taskId: task.id, ref: task.ref, kind: task.kind } }))
      try {
        const res = await doFetch(EXPO_PUSH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(messages),
        })
        const json = (await res.json().catch(() => null)) as { data?: { status: string; details?: { error?: string } }[] } | null
        const dead = (json?.data ?? []).flatMap((ticket, i) => (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered' ? [tokens[i]!] : []))
        if (dead.length) await deps.store().removePushTokens(dead)
        deps.log.info('push sent', { userId, taskId: task.id, tokens: tokens.length, removed: dead.length, status: res.status })
        return { sent: tokens.length - dead.length }
      } catch (err) {
        deps.log.warn('push failed', { userId, taskId: task.id, err })
        return { sent: 0 }
      }
    },
  }
}

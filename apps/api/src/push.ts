// Expo push notifications for new "Needs you" tasks. No tokens, no request. Tokens Expo reports as
// DeviceNotRegistered are removed.
//
// A notification passes through Expo and then Apple or Google, and shows on a lock screen. So it carries no personal
// data: the same fixed, generic words for every task (a card's own title and body can name a broker, a listing's city
// or a relative), plus the task's id, kind and request reference (a random code) so the app can open the right card.
// What the task says is read in the app, after sign-in.
//
// How long a device is notified: until its sign-in signs out (app.ts removes it), until someone else signs in on the
// same phone (the store hands the device over), until Expo says the app is gone, or until the profile is deleted.
// Not until the session runs out: a session lasts a week without use, and the card a customer must answer ("Is this
// you?", a broker's reply) often comes weeks after they last opened the app. This is the only way they hear of it.

import { PUSH_CHANNEL, type Task } from '@sepia/contracts'
import type { AppStore } from '@sepia/db'
import type { Logger } from './log.ts'

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
/** The whole visible text of every notification. Never the task's own title or body. */
const isExpoToken = (t: string) => /^Expo(nent)?PushToken\[.+\]$/.test(t)

export interface Push {
  notifyTask(userId: string, task: Task): Promise<{ sent: number }>
  /** The operator's own phones, when an alert cannot be emailed (ops.ts). Fixed words: nothing about a customer. */
  notifyOperator(userId: string): Promise<{ sent: number }>
}

/** What a push says: nothing about the person, the broker or the listing. It passes through Expo, Apple and Google. */
export const PUSH_TEXT = { title: 'Sepia Privacy', own: 'Something in your account needs you.', other: 'Something needs you for someone you manage.', operator: 'Sepia cannot send email. Look at the server.' } as const

export function createPush(deps: { store: () => AppStore; log: Logger; fetch?: typeof fetch; loginsFor?: (profileId: string) => Promise<string[]> }): Push {
  const doFetch = deps.fetch ?? fetch
  return {
    async notifyOperator(userId) {
      try {
        const tokens = (await deps.store().listPushTokens(userId)).map((t) => t.token).filter(isExpoToken)
        if (!tokens.length) return { sent: 0 }
        const res = await doFetch(EXPO_PUSH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(tokens.map((to) => ({ to, title: PUSH_TEXT.title, body: PUSH_TEXT.operator, sound: 'default', channelId: PUSH_CHANNEL }))),
        })
        return { sent: res.ok ? tokens.length : 0 }
      } catch (err) {
        deps.log.warn('operator push failed', { err })
        return { sent: 0 }
      }
    },

    async notifyTask(userId, task) {
      const found = new Map<string, boolean>()
      try {
        // The phones of whoever answers for this profile: the person, or a dependent's guardians.
        const logins = (await deps.loginsFor?.(userId)) ?? [userId]
        for (const id of new Set([userId, ...logins])) for (const t of await deps.store().listPushTokens(id)) if (isExpoToken(t.token)) found.set(t.token, id === userId)
      } catch (err) {
        // Called without being awaited when a card is written: it must never throw.
        deps.log.warn('push skipped: could not read the phones', { taskId: task.id, err })
        return { sent: 0 }
      }
      const tokens = [...found.keys()]
      if (!tokens.length) return { sent: 0 }
      // Ids only in `data`, so a tap can open the right card; the words come from the app after sign-in.
      const messages = tokens.map((to) => ({ to, title: PUSH_TEXT.title, body: found.get(to) ? PUSH_TEXT.own : PUSH_TEXT.other, sound: 'default', channelId: PUSH_CHANNEL, data: { taskId: task.id, ref: task.ref, kind: task.kind } }))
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

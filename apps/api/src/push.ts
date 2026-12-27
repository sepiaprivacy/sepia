// Expo push notifications. No tokens, no request. Tokens Expo reports as DeviceNotRegistered are removed.
//
// A notification passes through Expo and then Apple or Google, and shows on a lock screen that somebody else may see.
// So it carries no personal data: a few fixed, generic sentences (a card's own title and body can name a broker, a
// listing's city or a relative), plus the id of the one card it is about, a random code, so the app can open it. What
// there is to read is read in the app, after sign-in. When one is due is decided in notices.ts.
//
// How long a device is notified: until its sign-in signs out (app.ts removes it), until someone else signs in on the
// same phone (the store hands the device over), until Expo says the app is gone, or until the profile is deleted.
// Not until the session runs out: a session lasts a week without use, and the card a customer must answer ("Is this
// you?", a broker's reply) often comes weeks after they last opened the app. This is the only way they hear of it.

import { PUSH_CHANNEL, PUSH_RESULT_TEXT } from '@sepia/contracts'
import type { AppStore } from '@sepia/db'
import type { Logger } from './log.ts'

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
const isExpoToken = (t: string) => /^Expo(nent)?PushToken\[.+\]$/.test(t)

/** Every sentence an alert can show. Nothing about the person, the broker or the listing. */
export const PUSH_TEXT = {
  title: 'Sepia Privacy',
  own: 'Something in your account needs you.',
  other: 'Something needs you for someone you manage.',
  result: PUSH_RESULT_TEXT,
  /** Discreet mode, for people who turned alerts on all the same. */
  discreet: 'You have an update.',
  operator: 'Sepia cannot send email. Look at the server.',
} as const
type PushBody = Exclude<(typeof PUSH_TEXT)[keyof typeof PUSH_TEXT], typeof PUSH_TEXT.title>

export interface Push {
  /** One alert to every phone of a login. Only the sentences above can be sent. */
  notify(loginId: string, alert: { body: PushBody; channel: string; taskId?: string }): Promise<{ sent: number }>
}

export function createPush(deps: { store: () => AppStore; log: Logger; fetch?: typeof fetch }): Push {
  const doFetch = deps.fetch ?? fetch
  return {
    async notify(loginId, { body, channel, taskId }) {
      try {
        const tokens = [...new Set((await deps.store().listPushTokens(loginId)).map((t) => t.token).filter(isExpoToken))]
        if (!tokens.length) return { sent: 0 }
        const res = await doFetch(EXPO_PUSH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(tokens.map((to) => ({ to, title: PUSH_TEXT.title, body, sound: 'default', channelId: channel, ...(taskId ? { data: { taskId } } : {}) }))),
        })
        const json = (await res.json().catch(() => null)) as { data?: { status: string; details?: { error?: string } }[] } | null
        const dead = (json?.data ?? []).flatMap((ticket, i) => (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered' ? [tokens[i]!] : []))
        if (dead.length) await deps.store().removePushTokens(dead)
        deps.log.info('push sent', { tokens: tokens.length, removed: dead.length, status: res.status })
        return { sent: res.ok ? tokens.length - dead.length : 0 }
      } catch (err) {
        // An alert that cannot be sent never stops the work it is about.
        deps.log.warn('push failed', { err })
        return { sent: 0 }
      }
    },
  }
}

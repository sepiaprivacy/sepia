/**
 * Android with three buttons at the bottom: the app draws behind them and they have no colour of their own (app.json,
 * `enforceContrast: false`, as Android advises for an app with a bar down there; otherwise a pale strip lies over it).
 * So the app says how the buttons are drawn: light on ink, dark on paper. The tab bar is ink in both schemes.
 * https://developer.android.com/develop/ui/views/layout/edge-to-edge#create-transparent-system-bars
 */
export const barButtons = (at: { onTabs: boolean; scheme: 'light' | 'dark' }): 'light' | 'dark' => (at.onTabs || at.scheme === 'dark' ? 'light' : 'dark')

/**
 * The pages of the frame of sign-up and setup (src/ink/Frame.tsx) are paper whatever the phone asks for, and cover what is
 * behind the buttons themselves. By the first part of their address.
 */
const FRAMED = new Set(['register', 'sign-in', 'invite', 'onboarding', 'auth', 'email-confirmed', 'goodbye', '+not-found'])
export const isFramed = (segment: string): boolean => FRAMED.has(segment)

/**
 * How much of a page's foot to cover on Android with three buttons, where no tab bar of ours stands behind them: a page
 * scrolls under them, and the words there and the buttons made each other unreadable. The thin line of gesture navigation
 * (24 points, the buttons are 48) hides nothing, so there the page runs to the edge.
 */
export const underButtons = (at: { os: string; bottom: number }): number => (at.os === 'android' && at.bottom >= 40 ? at.bottom : 0)

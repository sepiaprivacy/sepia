/**
 * Android with three buttons at the bottom: the app draws behind them and they have no colour of their own (app.json,
 * `enforceContrast: false`, as Android advises for an app with a bar down there; otherwise a pale strip lies over it).
 * So the app says how the buttons are drawn: light on ink, dark on paper. The tab bar is ink in both schemes.
 * https://developer.android.com/develop/ui/views/layout/edge-to-edge#create-transparent-system-bars
 */
export const barButtons = (at: { onTabs: boolean; scheme: 'light' | 'dark' }): 'light' | 'dark' => (at.onTabs || at.scheme === 'dark' ? 'light' : 'dark')

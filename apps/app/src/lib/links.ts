import { Linking, Platform } from 'react-native'
import * as WebBrowser from 'expo-web-browser'
import { brand } from '@sepia/brand'

/** Where a customer can reach a person, and where the promises are written down. One place, so no screen invents one. */
export const SUPPORT_EMAIL = `privacy@${brand.domain}`
export const SITE = `https://${brand.domain}`
export const TERMS_URL = `${SITE}/terms`
export const PRIVACY_URL = `${SITE}/privacy`
export const SECURITY_URL = `${SITE}/security`
export const REPO_URL = 'https://github.com/sepiaprivacy/sepia'

/** A page of our own site. Compared by host: `https://sepiaprivacy.com.example.net` is somebody else's. */
export const isOwnPage = (url: string): boolean => url === SITE || url.startsWith(`${SITE}/`)

/**
 * Open one of our own pages (terms, privacy policy, security). On phones over the app, with a Done button, so nobody loses
 * their place in sign-up; a page of somebody else's goes to the phone's own browser instead (components/Linked.tsx).
 */
export async function openOwnPage(url: string): Promise<void> {
  if (Platform.OS === 'web') return void (await Linking.openURL(url))
  await WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url))
}

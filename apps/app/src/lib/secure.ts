import { Platform } from 'react-native'
import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'

/**
 * The keychain (iOS) and keystore (Android), for the session and the few things kept beside it. "This device only": a
 * session is not copied into a backup or onto the next phone.
 */
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

export const secureStore = {
  getItem: (key: string) => SecureStore.getItem(key, options),
  getItemAsync: (key: string) => SecureStore.getItemAsync(key, options),
  setItem: (key: string, value: string) => SecureStore.setItem(key, value, options),
  setItemAsync: (key: string, value: string) => SecureStore.setItemAsync(key, value, options),
  deleteItemAsync: (key: string) => SecureStore.deleteItemAsync(key, options),
}

const mark = () => new File(Paths.document, 'installed')

/**
 * Has this install of the app never started before? iOS keeps an app's keychain when the app is deleted, so without
 * this, somebody who deletes the app and installs it again later (or hands the phone on in between) would be signed in
 * at once. The app's own files do go with it, so a file says whether this install has started before.
 */
export function isFreshInstall(): boolean {
  if (Platform.OS !== 'ios') return false
  try {
    return !mark().exists
  } catch {
    return false // never sign anyone out over a file that could not be read
  }
}

/** Only after what an earlier install left is gone, so an app closed half-way tries again. */
export function markInstalled(): void {
  try {
    mark().create()
  } catch {
    // tried again at the next start
  }
}

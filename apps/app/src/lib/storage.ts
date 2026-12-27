import { Platform } from 'react-native'
import { secureStore } from './secure'

/** Small key-value persistence: localStorage on web, the keychain/keystore on iOS and Android. */
export const kv = {
  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = Platform.OS === 'web' ? globalThis.localStorage?.getItem(key) ?? null : await secureStore.getItemAsync(key)
      return raw ? (JSON.parse(raw) as T) : null
    } catch {
      return null
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    try {
      const raw = JSON.stringify(value)
      if (Platform.OS === 'web') globalThis.localStorage?.setItem(key, raw)
      else await secureStore.setItemAsync(key, raw)
    } catch {
      // Storage full or unavailable (private browsing): the app still works, it just won't resume.
    }
  },
  async remove(key: string): Promise<void> {
    try {
      if (Platform.OS === 'web') globalThis.localStorage?.removeItem(key)
      else await secureStore.deleteItemAsync(key)
    } catch {
      // ignore
    }
  },
}

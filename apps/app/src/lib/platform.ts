import { Platform } from 'react-native'

/** The installed app, as opposed to the web app: what only a phone needs hangs on this, and the web stays as it is. */
export const NATIVE = Platform.OS !== 'web'

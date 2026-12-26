import { uuid } from 'expo'

/**
 * A value nobody can guess, on a phone: two version 4 UUIDs of the system's (`UUID` on iOS, `java.util.UUID` on Android,
 * both from the secure generator), 244 random bits. React Native has no `crypto`, and Expo brings this with it.
 */
export const unguessable = (): string => `${uuid.v4()}${uuid.v4()}`.replace(/-/g, '').toLowerCase()

import { config } from '../lib/config'
import { httpApi } from './http'
import { mockApi } from './mock'
import type { Api } from './types'

/** The API the app talks to: the real one, or in-memory fixtures with EXPO_PUBLIC_API_MOCK=1. */
export const api: Api = config.mock ? mockApi : httpApi

import { useDashboard } from '../api'
import { config } from '../lib/config'
import type { Standing } from '../lib/words'
import { useBilling } from './useBilling'

/** Does this profile have a plan that includes removal, and are letters going out at all? Unknown counts as yes. */
export function useStanding(): Standing {
  const { status } = useBilling()
  const dash = useDashboard()
  return { noPlan: config.mode !== 'self' && status?.mode === 'live' && status.removal === false, held: dash.data?.agent.held === true, lettersOnly: dash.data?.agent.lettersOnly === true }
}

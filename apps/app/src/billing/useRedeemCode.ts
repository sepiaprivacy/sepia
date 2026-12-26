import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { BillingStatus } from '@sepia/contracts'
import { api, queryKeys } from '../api'
import { memory, type PendingCode } from '../auth/memory'
import { rules } from './rules'
import { billingKeys } from './useBilling'

export const pendingCodeKey = ['pending-code'] as const

/** The code still waiting on this device, with the reason when it did not work at sign-up. */
export const usePendingCode = (): PendingCode | null => useQuery({ queryKey: pendingCodeKey, queryFn: () => memory.code(), enabled: rules.codes }).data ?? null

/**
 * Uses an access code for the signed-in account and refreshes everything a plan changes. The API's words are thrown on
 * failure. A code that was used is forgotten on this device at once.
 */
export function useRedeemCode() {
  const qc = useQueryClient()
  return useCallback(
    async (code: string): Promise<BillingStatus> => {
      const status = await api.redeemCode(code)
      await memory.setCode(null)
      qc.setQueryData(pendingCodeKey, null)
      qc.setQueryData(billingKeys.status, status)
      for (const queryKey of [queryKeys.household, queryKeys.dashboard, queryKeys.peopleSearch, queryKeys.firstLetters, queryKeys.letterPreview]) void qc.invalidateQueries({ queryKey })
      return status
    },
    [qc],
  )
}

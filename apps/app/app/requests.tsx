import { Redirect, useLocalSearchParams } from 'expo-router'
import type { CompanyPart } from '@sepia/contracts'

/** What the old filters mean among the parts the companies are counted in. */
const PART: Record<string, CompanyPart> = { removed: 'deleted', 'mark:gone': 'deleted', waiting: 'in_time', overdue: 'late', working: 'ours', needs_you: 'needs_you', queued: 'to_write', 'mark:open': 'to_write', stuck: 'unreachable' }

/** The list of requests before it became a part of Reports. */
export default function Requests() {
  const { filter } = useLocalSearchParams<{ filter?: string }>()
  const part = filter ? PART[filter] : undefined
  return <Redirect href={{ pathname: '/reports', params: { show: 'companies', ...(part ? { part } : {}) } }} />
}

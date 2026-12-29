import { Redirect, useLocalSearchParams } from 'expo-router'

/** The page of news before it was called What's new. Emails and alerts still lead here. */
export default function Progress() {
  const { report } = useLocalSearchParams<{ report?: string }>()
  return <Redirect href={report === 'ninety_days' || report === 'year' ? `/report/${report}` : '/whats-new'} />
}

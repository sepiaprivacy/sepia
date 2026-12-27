import { Redirect, useLocalSearchParams } from 'expo-router'

/** The address this page had before: bookmarks and sign-in links that lead back to it go on working. */
export default function Family() {
  const params = useLocalSearchParams<{ create?: string; joined?: string; purged?: string }>()
  return <Redirect href={{ pathname: '/people', params }} />
}

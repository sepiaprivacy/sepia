import { Redirect, useLocalSearchParams } from 'expo-router'

/** The page about people-search sites before each search had its own report. `add`: a detail a site waits for, given with the others now. */
export default function PeopleSearch() {
  const { add } = useLocalSearchParams<{ add?: string }>()
  return <Redirect href={add ? { pathname: '/information', params: { add } } : { pathname: '/search/[id]', params: { id: 'newest' } }} />
}

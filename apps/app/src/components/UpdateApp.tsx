import type { ReactNode } from 'react'
import { Linking, Platform } from 'react-native'
import { AuthShell } from '../auth/AuthShell'
import { useOutdated } from '../lib/version'
import { Button } from './ui'

const STORE = Platform.OS === 'ios' ? 'the App Store' : 'Google Play'

/** In place of the app when the API no longer answers this version. The account and the work go on without it. */
export function UpdateGate({ children }: { children: ReactNode }) {
  const outdated = useOutdated()
  if (!outdated) return children
  const url = outdated.storeUrl
  return (
    <AuthShell title="Update the app" quiet="to go on." scene={{ kind: 'globe' }} lead={`This version of Sepia is too old to work with our service. Your account and your requests are not affected.${url ? '' : ` Open ${STORE} and update Sepia Privacy.`}`} routed={false} footer={url ? <Button label={`Open ${STORE}`} size="lg" onPress={() => void Linking.openURL(url)} /> : undefined} />
  )
}

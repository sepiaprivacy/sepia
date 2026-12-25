import { Platform, View } from 'react-native'
import { Text } from '../components/Text'
import { openOwnPage, PRIVACY_URL, TERMS_URL } from '../lib/links'
import { space } from '../theme/tokens'
import { saleTerms } from './offer'

/** Beside every button that sells a plan, without another tap: what is charged and when, how it stops, and the two links. */
export function SaleTerms() {
  const link = (label: string, url: string) => (
    <Text variant="caption" role="link" onPress={() => void openOwnPage(url)} suppressHighlighting style={{ textDecorationLine: 'underline', paddingVertical: space.sm }}>
      {label}
    </Text>
  )
  return (
    <View style={{ gap: space.xs }}>
      <Text variant="caption" tone="muted">
        {saleTerms(Platform.OS)}
      </Text>
      <View style={{ flexDirection: 'row', gap: space.lg }}>
        {link('Terms', TERMS_URL)}
        {link('Privacy Policy', PRIVACY_URL)}
      </View>
    </View>
  )
}

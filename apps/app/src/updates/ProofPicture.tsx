import { useState } from 'react'
import { View } from 'react-native'
import { ApiImage } from '../components/ApiImage'
import { Text } from '../components/Text'
import { MOCK_SCREENSHOT } from '../api/mock-people-search'
import { shortDate } from '../lib/format'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

const FORM = require('../../assets/mock/form-confirmation.png')

/**
 * A people-search page that is gone, before and after: the picture from when it still showed the person, and what we read
 * when we opened it again. Its picture shows the listing, so it stays closed until it is asked for.
 */
export function ProofPicture({ picture, before }: { picture: string | null; /** When the page was read again. */ before: number }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const [open, setOpen] = useState(false)
  const cell = { flex: large ? undefined : 1, padding: space.lg, gap: space.lg, minHeight: 116 } as const
  const strong = { fontWeight: '500' as const, fontSize: 18, lineHeight: 24 }
  return (
    <View style={{ gap: space.sm }}>
      <View style={{ flexDirection: large ? 'column' : 'row' }}>
        <View style={[cell, { backgroundColor: c.sunken }]}>
          <Text variant="mono" tone="muted">
            Before
          </Text>
          <Text tone="muted" style={[strong, { textDecorationLine: 'line-through' }]}>
            On the page
          </Text>
        </View>
        <View style={[cell, { backgroundColor: c.accent }]}>
          <Text variant="mono" color={c.accentInk} style={{ opacity: 0.7 }}>
            {shortDate(before)}
          </Text>
          <Text color={c.accentInk} style={strong}>
            Gone
          </Text>
        </View>
      </View>
      {picture ? (
        <>
          <Text variant="caption" role="button" aria-expanded={open} onPress={() => setOpen(!open)} suppressHighlighting style={{ textDecorationLine: 'underline', alignSelf: 'flex-start', paddingVertical: 12 }}>
            {open ? 'Hide the picture' : 'Show the picture from before'}
          </Text>
          {open ? <ApiImage path={picture} fallback={picture === MOCK_SCREENSHOT ? FORM : undefined} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel="The page as it was when it still showed the listing" /> : null}
        </>
      ) : (
        <Text variant="caption" tone="muted">
          No picture was kept from before.
        </Text>
      )}
    </View>
  )
}

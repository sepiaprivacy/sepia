import { useEffect, useState } from 'react'
import { Image, ScrollView, View, type ImageSourcePropType } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MOCK_SCREENSHOT, MOCK_SEARCH_PAGE } from '../api/mock-people-search'
import { deliverPicture } from '../lib/files'
import { useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { Overlay } from './Overlay'
import { Text } from './Text'
import { Button } from './ui'

const MOCK_IMAGES: Record<string, number> = { [MOCK_SCREENSHOT]: require('../../assets/mock/form-confirmation.png'), [MOCK_SEARCH_PAGE]: require('../../assets/mock/search-page.png') }
/** The mock's own pictures. Everything else comes from the API. */
export const pictureOf = (path: string): number | undefined => MOCK_IMAGES[path]

/** A browser window as Sepia opens it, until the picture says its own size. */
const WINDOW = { width: 1280, height: 900 }

/** The picture at its own size, to move around in. On iOS it can be pinched too. Saving hands over the file as it was taken. */
export function FullSize({ source, label, name, onClose }: { source: ImageSourcePropType; label: string; name: string; onClose: () => void }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const at = typeof source === 'object' && 'uri' in source ? source.uri : undefined
  const uri = at && /^(blob|data):/.test(at) ? at : null
  const [size, setSize] = useState(WINDOW)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (uri) Image.getSize(uri, (width, height) => setSize({ width, height }), () => {})
  }, [uri])
  return (
    <Overlay visible onClose={onClose} label={label} boxStyle={{ flex: 1, borderWidth: 0 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md, paddingTop: insets.top + space.sm, paddingBottom: space.sm, paddingHorizontal: space.lg, borderBottomWidth: 1, borderBottomColor: c.line }}>
        <Button label="Close" size="sm" variant="secondary" onPress={onClose} />
        {uri ? <Button label="Save picture" size="sm" variant="secondary" onPress={() => void deliverPicture(uri, `${name}.png`).then(() => setFailed(false), () => setFailed(true))} /> : null}
      </View>
      {failed ? (
        <Text variant="small" tone="danger" role="alert" style={{ padding: space.lg }}>
          The picture could not be saved.
        </Text>
      ) : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: insets.bottom }} maximumZoomScale={4} minimumZoomScale={0.25}>
        <ScrollView horizontal>
          <Image source={source} style={size} accessibilityLabel={label} />
        </ScrollView>
      </ScrollView>
    </Overlay>
  )
}


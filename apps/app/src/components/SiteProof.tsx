import { useEffect, useState, type ReactNode } from 'react'
import { Image, Pressable, ScrollView, View, type ImageSourcePropType } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { PeopleSearchAttempt, PeopleSearchPageCheck, PeopleSearchSiteRow } from '@sepia/contracts'
import { MOCK_SCREENSHOT, MOCK_SEARCH_PAGE } from '../api/mock-people-search'
import { deliverPicture } from '../lib/files'
import { shortDate } from '../lib/format'
import { byScan, checkFacts, deciding, hasProof, proofFacts, type ProofFact } from '../lib/search-proof'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { ApiImage } from './ApiImage'
import { useOpenLink } from './Linked'
import { Overlay } from './Overlay'
import { Text } from './Text'
import { Button, Facts } from './ui'

const MOCK_IMAGES: Record<string, number> = { [MOCK_SCREENSHOT]: require('../../assets/mock/form-confirmation.png'), [MOCK_SEARCH_PAGE]: require('../../assets/mock/search-page.png') }

/** A screenshot kept as proof, served by the API behind the session. It opens at its full size, where it can be read and saved. */
export function Shot({ path, label }: { path: string; label: string }) {
  const { c } = useTheme()
  const [source, setSource] = useState<ImageSourcePropType | null>(null)
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable role="button" accessibilityLabel={`${label}. Open full size`} disabled={!source} onPress={() => setOpen(true)}>
        <View style={{ borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}>
          <ApiImage path={path} fallback={MOCK_IMAGES[path]} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={label} onLoaded={setSource} />
        </View>
        {source ? (
          <Text variant="caption" style={{ textDecorationLine: 'underline', paddingVertical: space.md }}>
            Open full size
          </Text>
        ) : null}
      </Pressable>
      {open && source ? <FullSize source={source} label={label} name={path.split('/').at(-2) ?? 'screenshot'} onClose={() => setOpen(false)} /> : null}
    </View>
  )
}

/** A browser window as Sepia opens it, until the picture says its own size. */
const WINDOW = { width: 1280, height: 900 }

/** The picture at its own size, to move around in. On iOS it can be pinched too. Saving hands over the file as it was taken. */
function FullSize({ source, label, name, onClose }: { source: ImageSourcePropType; label: string; name: string; onClose: () => void }) {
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
        <Text variant="caption" tone="danger" role="alert" style={{ padding: space.lg }}>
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

/**
 * One site's result, which opens to its proof: each search of it, what was asked, what the page said and the picture.
 * `children` is the line itself, and `says` the same in words, for a screen reader. Without either, only the link is shown.
 * Nothing is loaded before it is opened. A site with nothing to show is a plain line.
 */
export function SiteProof({ site, says, children }: { site: PeopleSearchSiteRow; says?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  if (!hasProof(site)) return children ? <View>{children}</View> : null
  const verb = open ? 'Hide the proof' : 'See the proof'
  return (
    <View>
      <Pressable role="button" aria-expanded={open} accessibilityLabel={`${says ? `${says}. ${verb}` : `${verb} from ${site.name}`}`} onPress={() => setOpen(!open)} style={{ minHeight: 44, justifyContent: 'center', alignSelf: children ? 'stretch' : 'flex-start' }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <>
            {children}
            <Text variant="caption" tone={pressed || hovered ? 'ink' : 'muted'} style={{ textDecorationLine: 'underline', paddingTop: children ? space.xs : 0 }}>
              {verb}
            </Text>
          </>
        )}
      </Pressable>
      {open ? <Proof site={site} /> : null}
    </View>
  )
}

function Proof({ site }: { site: PeopleSearchSiteRow }) {
  const { c } = useTheme()
  const attempts = site.attempts ?? []
  const main = deciding(site)
  return (
    // Off: the list around it is read out as results arrive, and what somebody opens themselves is not news.
    <View accessibilityLiveRegion="none" aria-live="off" style={{ marginTop: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.md, backgroundColor: c.sunken, gap: space.xl }}>
      {attempts.length ? (
        byScan(attempts).flatMap((scan, _, scans) => scan.map((a, i) => <Attempt key={a.id} attempt={a} site={site} title={[scan.length > 1 || scans.length > 1 ? `Search ${i + 1} of ${scan.length}` : '', scans.length > 1 ? `scan of ${shortDate(scan[0]!.startedAt)}` : ''].filter(Boolean).join(', ') || null} shown={a === main} />))
      ) : (
        <View style={{ gap: space.md }}>
          <Text variant="caption" tone="muted">
            {`There is no full record of this search${site.searchedAt ? ` from ${shortDate(site.searchedAt)}` : ''}. Sepia keeps one for searches made since that was added.`}
          </Text>
          {site.searched?.length ? <Facts quiet items={[{ k: 'Searched', v: site.searched.join('; ') }]} /> : null}
          {site.resultsScreenshotUrl ? <Shot path={site.resultsScreenshotUrl} label={`Screenshot of the page ${site.name} showed`} /> : null}
        </View>
      )}
    </View>
  )
}

function Attempt({ attempt: a, site, title, shown }: { attempt: PeopleSearchAttempt; site: PeopleSearchSiteRow; title: string | null; shown: boolean }) {
  const openLink = useOpenLink()
  const [picture, setPicture] = useState(shown)
  return (
    <View style={{ gap: space.md }}>
      {title ? <Text variant="bodyStrong">{title}</Text> : null}
      <Facts
        quiet
        items={[
          ...factLines(proofFacts(a, site.domain), `Open the page reached on ${site.name}`, openLink),
          ...hashLine(a.screenshotSha256),
        ]}
      />
      {a.screenshotUrl ? (
        picture ? (
          <Shot path={a.screenshotUrl} label={`Screenshot of the page ${site.name} showed for ${a.label}`} />
        ) : (
          <SmallLink label="See the screenshot" says={`See the screenshot of ${a.label} on ${site.name}`} onPress={() => setPicture(true)} />
        )
      ) : (
        <Text variant="caption" tone="muted">
          {a.screenshotSha256 ? 'The screenshot has been deleted, as it is after 30 days or when a newer search has its own. Its sha256 stays.' : 'No screenshot was taken.'}
        </Text>
      )}
    </View>
  )
}

/** An underlined line to press. A Pressable button: on the web a Text cannot be reached with the keyboard, and a link role does not answer to Enter. */
function SmallLink({ label, says, onPress }: { label: string; says: string; onPress: () => void }) {
  return (
    <Pressable role="button" accessibilityLabel={says} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
      <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
        {label}
      </Text>
    </Pressable>
  )
}

const factLines = (facts: ProofFact[], says: string, open: (url: string) => unknown) =>
  facts.map(({ k, v, url }) => ({
    k,
    v: (
      <>
        <Text variant="caption" selectable>
          {v}
        </Text>
        {url ? <SmallLink label="Open this page" says={says} onPress={() => void open(url)} /> : null}
      </>
    ),
  }))

const hashLine = (sha256: string | null) =>
  sha256
    ? [
        {
          k: 'Screenshot sha256',
          v: (
            <Text variant="caption" mono tone="muted" selectable>
              {sha256}
            </Text>
          ),
        },
      ]
    : []

/** The last look at a listing's own page after an opt-out: what "gone" rests on, or why it is not said yet. */
export function PageCheck({ check, siteName }: { check: PeopleSearchPageCheck; siteName: string }) {
  const [open, setOpen] = useState(false)
  const openLink = useOpenLink()
  return (
    <View style={{ gap: space.md }}>
      <SmallLink label={open ? 'Hide the page check' : 'See the page check'} says={`${open ? 'Hide' : 'See'} the last check of this listing’s page on ${siteName}`} onPress={() => setOpen(!open)} />
      {open ? (
        <>
          <Facts quiet items={[...factLines(checkFacts(check), `Open the page checked on ${siteName}`, openLink), ...hashLine(check.screenshotSha256)]} />
          {check.screenshotUrl ? <Shot path={check.screenshotUrl} label={`Screenshot of the listing’s page on ${siteName} when it was checked`} /> : null}
        </>
      ) : null}
    </View>
  )
}

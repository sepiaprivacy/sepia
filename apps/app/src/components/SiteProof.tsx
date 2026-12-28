import { useEffect, useState, type ReactNode } from 'react'
import { Image, Pressable, ScrollView, View, type ImageSourcePropType } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { PeopleSearchAttempt, PeopleSearchPageCheck, PeopleSearchSiteRow } from '@sepia/contracts'
import { MOCK_SCREENSHOT, MOCK_SEARCH_PAGE } from '../api/mock-people-search'
import { deliverPicture } from '../lib/files'
import { shortDate } from '../lib/format'
import { byScan, checkFacts, deciding, hasProof, proofFacts, type ProofFact } from '../lib/search-proof'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { ApiImage } from './ApiImage'
import { useOpenLink } from './Linked'
import { Overlay } from './Overlay'
import { Text } from './Text'
import { Button, Facts } from './ui'

const MOCK_IMAGES: Record<string, number> = { [MOCK_SCREENSHOT]: require('../../assets/mock/form-confirmation.png'), [MOCK_SEARCH_PAGE]: require('../../assets/mock/search-page.png') }

/** A screenshot kept as proof, served by the API behind the session. It opens at its full size, where it can be read and saved. */
export function Shot({ path, label, caption, strip, beside }: { path: string; label: string; /** Said under it, in words for the eye; `label` says it to a screen reader. */ caption?: string; /** Only the top of the page, where a phone has little room: the rest is one press away. */ strip?: boolean; /** Another link on the line below. */ beside?: ReactNode }) {
  const { c } = useTheme()
  const [source, setSource] = useState<ImageSourcePropType | null>(null)
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable role="button" accessibilityLabel={`${label}. Open full size`} disabled={!source} onPress={() => setOpen(true)}>
        <View style={[{ borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: c.line }, strip ? { aspectRatio: 5 / 2 } : null]}>
          <ApiImage path={path} fallback={MOCK_IMAGES[path]} style={{ width: '100%', aspectRatio: 16 / 10, backgroundColor: c.sunken }} accessibilityLabel={label} onLoaded={setSource} />
        </View>
        {caption ? (
          <Text variant="caption" tone="muted" style={{ paddingTop: space.md }}>
            {caption}
          </Text>
        ) : null}
      </Pressable>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.xl }}>
        {/* The picture itself says so to a screen reader and takes the keyboard. */}
        {source ? (
          <Pressable aria-hidden accessible={false} focusable={false} tabIndex={-1} onPress={() => setOpen(true)} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
              See it in full
            </Text>
          </Pressable>
        ) : null}
        {beside}
      </View>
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
 * `children` is the line itself, and `says` the same in words, for a screen reader.
 * Nothing is loaded before it is opened. A site with nothing to show is a plain line.
 */
export function SiteProof({ site, says, children }: { site: PeopleSearchSiteRow; says: string; children: ReactNode }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  const [open, setOpen] = useState(false)
  // As wide as the lines that open, so that the results stand in one column.
  if (!hasProof(site)) return <View style={{ paddingRight: space.md + 18 }}>{children}</View>
  const verb = open ? 'Hide the proof' : 'See the proof'
  return (
    <View>
      <Pressable role="button" aria-expanded={open} accessibilityLabel={`${says}. ${verb}`} onPress={() => setOpen(!open)} style={{ minHeight: 44, justifyContent: 'center' }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ flex: 1 }}>{children}</View>
            <View aria-hidden style={{ height: 24 * scale, justifyContent: 'center' }}>
              <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={pressed || hovered ? c.ink : c.muted} />
            </View>
          </View>
        )}
      </Pressable>
      {open ? (
        <View style={{ marginTop: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.md, backgroundColor: c.sunken }}>
          <Searches site={site} />
        </View>
      ) : null}
    </View>
  )
}

/** Every search of a site that is kept: what was asked, where the browser ended, what the page said and its picture. */
export function Searches({ site }: { site: PeopleSearchSiteRow }) {
  const attempts = site.attempts ?? []
  const main = deciding(site)
  return (
    // Off: the list around it is read out as results arrive, and what somebody opens themselves is not news.
    <View accessibilityLiveRegion="none" aria-live="off" style={{ gap: space.xl }}>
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
  const facts = proofFacts(a, site.domain)
  return (
    <View style={{ gap: space.md }}>
      {title ? <Text variant="bodyStrong">{title}</Text> : null}
      <Facts quiet items={factLines(facts.filter((f) => !f.technical), '', openLink)} />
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
      <Technical about={`the search for ${a.label} on ${site.name}`} items={[...factLines(facts.filter((f) => f.technical), `Open the page reached on ${site.name}`, openLink), ...hashLine(a.screenshotSha256)]} />
    </View>
  )
}

/** An underlined line to press. A Pressable button: on the web a Text cannot be reached with the keyboard, and a link role does not answer to Enter. */
function SmallLink({ label, says, expanded, onPress }: { label: string; says: string; expanded?: boolean; onPress: () => void }) {
  return (
    <Pressable role="button" aria-expanded={expanded} accessibilityLabel={says} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
      <Text variant="caption" style={{ textDecorationLine: 'underline' }}>
        {label}
      </Text>
    </Pressable>
  )
}

/** Addresses, the browser and checksums: kept for whoever wants to check the record, and closed until then. */
export function Technical({ items, about }: { items: { k: string; v: ReactNode }[]; about: string }) {
  const [open, setOpen] = useState(false)
  return items.length ? (
    <View>
      <SmallLink label="Technical details" says={`Technical details of ${about}`} expanded={open} onPress={() => setOpen(!open)} />
      {open ? <Facts quiet items={items} /> : null}
    </View>
  ) : null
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

export const hashLine = (sha256: string | null) =>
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
export function CheckProof({ check, siteName, picture }: { check: PeopleSearchPageCheck; siteName: string; /** False: it is on the page already. */ picture: boolean }) {
  const openLink = useOpenLink()
  const facts = checkFacts(check)
  return (
    <View style={{ gap: space.md }}>
      <Facts quiet items={factLines(facts.filter((f) => !f.technical), '', openLink)} />
      {picture && check.screenshotUrl ? <Shot path={check.screenshotUrl} label={`Screenshot of the listing’s page on ${siteName} when it was checked`} /> : null}
      <Technical about={`our check of the page on ${siteName}`} items={[...factLines(facts.filter((f) => f.technical), `Open the page checked on ${siteName}`, openLink), ...hashLine(check.screenshotSha256)]} />
    </View>
  )
}

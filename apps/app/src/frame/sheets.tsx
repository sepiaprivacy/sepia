import { useState, type ReactNode } from 'react'
import { Image, Pressable, View, type ImageSourcePropType } from 'react-native'
import type { PageBrief, StoryProof } from '@sepia/contracts'
import { useOpenLink } from '../components/Linked'
import { fullLines, Text } from '../components/Text'
import { Actions, Link } from '../components/ui'
import { ApiImage } from '../components/ApiImage'
import { FullSize, pictureOf } from '../components/Picture'
import { factRows, reasonsSaid } from '../lib/fits'
import { cutAtMarks, listed, moment } from '../lib/say'
import { NATIVE } from '../lib/platform'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { sheetOf } from '../theme/tokens'

// What lies on the ink. A letter is set as the mail it is, a page is the picture we took of it: nothing here is redrawn to look like
// somebody else's page.

/** Over a sheet: what it is, and what to know about it. */
export function Cap({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <View style={{ gap: 4, marginBottom: 16 }}>
      {title ? (
        <Text variant="heading" aria-level={2}>
          {title}
        </Text>
      ) : null}
      {typeof children === 'string' ? (
        <Text variant="small" tone="muted">
          {children}
        </Text>
      ) : (
        children
      )}
    </View>
  )
}

/** Paper, laid on the ink. `more`: the edges of what lies under it, only when there is more. */
export function Laid({ children, more = 0, label }: { children: ReactNode; more?: 0 | 1 | 2; label?: string }) {
  const { c } = useTheme()
  const edge = (i: 1 | 2) => <View aria-hidden style={{ position: 'absolute', left: 10 * i, right: 10 * i, top: -6 * i, height: 20, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: c.sheetUnder, opacity: i === 2 ? 0.55 : 1 }} />
  return (
    <View style={{ marginTop: more ? 12 : 0 }}>
      {more === 2 ? edge(2) : null}
      {more ? edge(1) : null}
      <PaletteOverride palette={sheetOf(c)}>
        <View accessibilityLabel={label} style={{ backgroundColor: c.sheet, borderRadius: 4, overflow: 'hidden' }}>
          {children}
        </View>
      </PaletteOverride>
    </View>
  )
}

/** From the edge of a sheet to its words. */
export const usePad = () => (useLayout().wide ? 32 : 20)

/** Lines of a letter's head, or facts about a page: what it is, and its value. */
export function Lines({ rows, mono }: { rows: readonly (readonly [string, string])[]; mono?: boolean }) {
  const { large, wide } = useLayout()
  const style = mono ? { fontSize: wide ? 13 : 12.5, lineHeight: wide ? 21 : 20.5 } : undefined
  return (
    <View style={{ gap: large ? 8 : mono ? 1 : 9 }}>
      {rows.map(([k, v]) => (
        <View key={k} style={{ flexDirection: large ? 'column' : 'row', columnGap: 14 }}>
          <Text variant={mono ? 'mono' : 'small'} tone="muted" style={[style, large ? undefined : { width: mono ? 72 : 92 }]}>
            {k}
          </Text>
          <Text variant={mono ? 'mono' : 'small'} selectable style={[style, large ? undefined : { flex: 1 }, mono && !NATIVE ? ({ overflowWrap: 'anywhere' } as object) : null]}>
            {v}
          </Text>
        </View>
      ))}
    </View>
  )
}

/** Words with those we rely on marked. */
export function Marked({ text, marks, mono, small }: { text: string; marks: readonly string[]; mono?: boolean; small?: boolean }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const variant = mono ? 'mono' : small ? 'small' : 'body'
  const size = mono ? { fontSize: wide ? 13 : 12.5, lineHeight: wide ? 21 : 20.5 } : undefined
  return (
    <Text variant={variant} selectable style={[size, fullLines, NATIVE ? null : ({ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } as object)]}>
      {cutAtMarks(text, marks).map((x, i) =>
        i % 2 ? (
          <Text key={i} variant={variant} style={[size, { backgroundColor: c.mark, color: '#1F1B18' }, NATIVE || !mono ? null : ({ boxShadow: `0 0 0 2px ${c.mark}`, borderRadius: 1 } as object)]}>
            {x}
          </Text>
        ) : (
          x
        ),
      )}
    </Text>
  )
}

/** Past this a letter opens with its first part on a phone, and the rest is one press away. */
const LONG = 900

/** Marked words that start later than this are not in sight under the head on a phone. */
const EARLY = 420

/** Between the head of a mail and its text. */
function Fold() {
  const { c } = useTheme()
  return <View aria-hidden style={{ marginVertical: 16, borderTopWidth: 1, borderColor: c.lineStrong, borderStyle: NATIVE ? 'solid' : 'dashed' }} />
}

/** A letter without our reference at the end of its subject: it is for machines, and longer than the subject. The mail had it. */
const plainSubject = (s: string) => s.replace(/\s*\[req-[\w-]+\]\s*$/, '')

/**
 * A mail as it was sent or came. On a phone a long one starts at the words we go by, and says that it began before. `brief`: only whom it
 * is from and when, where the whole of it is one press away.
 */
export function LetterSheet({ from, to, at, received, subject, text, marks = [], more, whole, brief }: { from: string; to: string; at: number | null; received?: boolean; subject?: string; text: string; marks?: readonly string[]; more?: 0 | 1 | 2; /** All of it at once. */ whole?: boolean; brief?: boolean }) {
  const { wide } = useLayout()
  const pad = usePad()
  const [open, setOpen] = useState(false)
  // From the paragraph the first of the marked words stands in, when that is not in sight at the top.
  const markAt = Math.min(...marks.map((m) => text.indexOf(m)).filter((i) => i >= 0))
  const from0 = whole || wide || !received || !(markAt > EARLY && markAt < Infinity) ? 0 : text.lastIndexOf('\n\n', markAt) + 1
  const rest = text.slice(from0)
  const first = rest.slice(0, LONG)
  // Never cut off before the words that matter.
  const cut = !whole && !wide && rest.length > LONG * 1.3 && marks.every((m) => first.includes(m) || !rest.includes(m))
  const long = cut || from0 > 0
  const shown = open || !long ? text : cut ? first.slice(0, first.lastIndexOf('\n') > LONG / 2 ? first.lastIndexOf('\n') : LONG) : rest
  return (
    <Laid more={more} label={received ? 'The reply' : 'The letter'}>
      <View style={{ paddingHorizontal: pad, paddingTop: wide ? 28 : 20, paddingBottom: wide ? 36 : 28 }}>
        <Lines mono rows={[brief && !received ? ['To', to] : ['From', from], ...(brief ? [] : [['To', to] as const]), ...(at ? [[received ? 'Received' : 'Sent', moment(at)] as const] : []), ...(subject && !brief ? [['Subject', whole ? subject : plainSubject(subject)] as const] : [])]} />
        <Fold />
        {from0 > 0 && !open ? (
          <Text variant="small" tone="muted" style={{ marginBottom: 10 }}>
            It begins before this.
          </Text>
        ) : null}
        <Marked mono text={shown.trim()} marks={marks} />
        {long ? <Link role="button" label={open ? 'Show less' : 'Read all of it'} expanded={open} onPress={() => setOpen(!open)} style={{ marginTop: 8 }} /> : null}
      </View>
    </Laid>
  )
}

/** A picture kept as proof: its top, and all of it one press away. */
export function Shown({ path, label, before, beside }: { path: string; label: string; before?: ReactNode; /** Another way on, in the line under the picture. */ beside?: ReactNode }) {
  const [source, setSource] = useState<ImageSourcePropType | null>(null)
  const [open, setOpen] = useState(false)
  // A browser window as we open it, until the picture says its own size.
  const [ratio, setRatio] = useState(1280 / 900)
  const { c } = useTheme()
  const pad = usePad()
  const loaded = (s: ImageSourcePropType) => {
    setSource(s)
    if (typeof s === 'object' && 'uri' in s && s.uri) Image.getSize(s.uri, (w, h) => w && h && setRatio(w / h), () => {})
  }
  return (
    <View>
      {before}
      <Pressable role="button" accessibilityLabel={`${label}. Open it in full`} disabled={!source} onPress={() => setOpen(true)} style={{ aspectRatio: Math.max(16 / 9, ratio), overflow: 'hidden', backgroundColor: c.sunken }}>
        <ApiImage path={path} fallback={pictureOf(path)} style={{ width: '100%', aspectRatio: ratio }} accessibilityLabel={label} onLoaded={loaded} />
      </Pressable>
      {source || beside ? (
        <View style={{ paddingHorizontal: pad, paddingVertical: 4 }}>
          <Actions>
            {source ? <Link role="button" label="See it in full" says={`See it in full: ${label}`} onPress={() => setOpen(true)} /> : null}
            {beside}
          </Actions>
        </View>
      ) : null}
      {open && source ? <FullSize source={source} label={label} name={path.split('/').at(-2) ?? 'picture'} onClose={() => setOpen(false)} /> : null}
    </View>
  )
}

/** The line with a page's address. */
function Address({ url }: { url: string }) {
  const pad = usePad()
  return (
    <View style={{ backgroundColor: 'rgba(31,27,24,0.07)', paddingHorizontal: pad, paddingVertical: 11 }}>
      <Text variant="mono" tone="muted" numberOfLines={1} style={{ fontSize: 12.5, lineHeight: 17 }}>
        {url.replace(/^https?:\/\/(www\.)?/, '')}
      </Text>
    </View>
  )
}

/** A page of a site as we saw it: what we read there as words, then the picture we took. */
export function PageSheet({ page, marks = [], more, open: withLink = true, you = null }: { page: PageBrief; marks?: readonly string[]; more?: 0 | 1 | 2; open?: boolean; /** A dependent's first name: whom it is compared with. */ you?: string | null }) {
  const pad = usePad()
  const openLink = useOpenLink()
  const rows: [string, string][] = [
    ...(page.age ? [['Age', String(page.age)] as [string, string]] : []),
    ...(page.places.length ? [[page.places.length > 1 ? 'Places' : 'Place', page.places.slice(0, 4).join('; ')] as [string, string]] : []),
    ...(page.relatives.length ? [['Family', page.relatives.slice(0, 4).join(', ')] as [string, string]] : []),
    ...(page.shows.includes('phone') ? [['Phone', 'A number is shown there'] as [string, string]] : []),
  ]
  const picture = page.picture ?? page.shownBy?.screenshotUrl ?? null
  const there = withLink && page.url ? <Link label="Open the page" says={`Open the page on ${page.site}`} onPress={() => void openLink(page.url)} /> : null
  const compared = factRows(page, you)
  const why = !compared.length && page.why.length ? reasonsSaid(page.why) : ''
  const marked = (v: string) => marks.some((m) => v.includes(m))
  return (
    <Laid more={more} label={`The page on ${page.site}`}>
      <Address url={page.url} />
      <View style={{ paddingHorizontal: pad, paddingTop: 20, paddingBottom: 20, gap: 12 }}>
        <Text variant="small" tone="muted">
          {page.shownBy ? `What ${page.shownBy.engine} showed` : 'What we read there'}
        </Text>
        <Text variant="heading" role={undefined} style={{ fontSize: 23, lineHeight: 28 }}>
          {page.name}
        </Text>
        <View style={{ gap: 8 }}>
          {(compared.length ? compared.map((r) => [r.label, r.shown, r] as const) : rows.map(([k, v]) => [k, v, null] as const)).map(([k, v, r], i) => (
            <View key={i} style={{ flexDirection: 'row', columnGap: 12 }}>
              <Text variant="small" tone="muted" style={{ width: 82 }}>
                {k}
              </Text>
              <View style={{ flex: 1 }}>
                {marked(v) ? <Marked small text={v} marks={marks} /> : <Text variant="small">{v}</Text>}
                {r?.says ? (
                  <Text variant="small" tone={r.against ? 'ink' : 'muted'} style={r.against ? { fontWeight: '500' } : undefined}>
                    {r.says}
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>
        {why ? <Text variant="small">{why}</Text> : null}
        {page.shownBy ? (
          <Text variant="small" tone="muted">
            This is what {page.shownBy.engine} showed, not the page itself.
          </Text>
        ) : null}
        {picture ? null : there}
      </View>
      {picture ? <Shown path={picture} label={`Picture of the page on ${page.site}, ${page.name}`} beside={there} /> : <NoPicture listing />}
    </Laid>
  )
}

/** `listing`: a page of a site a search found, of which only some are photographed. */
function NoPicture({ deleted, listing }: { deleted?: boolean; listing?: boolean }) {
  const pad = usePad()
  return (
    <Text variant="small" tone="muted" style={{ paddingHorizontal: pad, paddingBottom: 22 }}>
      {deleted ? 'The picture is deleted after 30 days. The date, the address and its fingerprint stay.' : listing ? 'We keep a picture of up to 3 listings per site for each search, and this is not one of them.' : 'No picture was taken.'}
    </Text>
  )
}

const LOOK: Record<string, string> = { gone: 'The page no longer shows you.', listed: 'The page was still up.', unreadable: 'We could not read the page.', found: 'We found this page.', shown: 'A search engine showed this page.' }
const FORM: Record<string, string> = {
  submitted: 'The site showed that the form arrived.',
  unconfirmed: 'We pressed send. The site did not say that it arrived.',
  blocked: 'The site turned our browser away.',
  needs_id: 'It wanted an ID. We never send one.',
  captcha_failed: 'It asked for a human check.',
  not_found: 'We did not find its form.',
  failed: 'The form did not work.',
  unavailable: 'Our browser was not available.',
}

/** The fingerprint of a picture and other things for whoever checks a record: closed until then. */
function Record({ rows }: { rows: readonly (readonly [string, string])[] }) {
  const [open, setOpen] = useState(false)
  if (!rows.length) return null
  return (
    <View>
      <Link role="button" quiet label="For the record" expanded={open} onPress={() => setOpen(!open)} />
      {open ? <Lines mono rows={rows} /> : null}
    </View>
  )
}

/** What lies behind one step of a request, whichever kind it is. */
export function ProofSheet({ proof: p, at, name = null }: { proof: StoryProof; at: number; /** A dependent's first name. */ name?: string | null }) {
  const pad = usePad()
  if ('messageId' in p)
    return (
      <View>
        <LetterSheet from={p.from} to={p.to} at={at} received={p.type === 'reply'} subject={p.subject} text={p.text} marks={p.marks} />
        {p.type === 'reply' ? (
          <Text variant="small" tone="muted" style={{ marginTop: 12 }}>
            {p.held ? 'We are checking the address it came from. It counts after that.' : p.verified === false ? 'It did not pass the check that it came from this company, so nothing was done with it.' : p.marks.length ? 'Marked: the words we go by.' : ''}
          </Text>
        ) : null}
      </View>
    )
  if (p.type === 'form')
    return (
      <Laid label="The form">
        {(p.finalUrl ?? p.startUrl) ? <Address url={(p.finalUrl ?? p.startUrl)!} /> : null}
        <View style={{ paddingHorizontal: pad, paddingVertical: 20, gap: 10 }}>
          <Text variant="heading" role={undefined}>
            {FORM[p.outcome] ?? 'The form was tried.'}
          </Text>
          {p.answer ? <Marked text={`“${p.answer}”`} marks={[p.answer]} /> : null}
          <Lines rows={[[p.pressedAt ? 'Sent' : 'Tried', moment(p.pressedAt ?? at)], ['It was given', p.given?.length ? listed(p.given) : 'Not recorded for this one']]} />
        </View>
        {p.picture ? <Shown path={p.picture} label="Picture of the page after the form" /> : <NoPicture />}
      </Laid>
    )
  return (
    <Laid label="The page">
      {p.url ? <Address url={p.url} /> : null}
      <View style={{ paddingHorizontal: pad, paddingVertical: 20, gap: 10 }}>
        <Text variant="heading" role={undefined}>
          {(LOOK[p.outcome] ?? 'We looked at the page.').replace(' you.', ` ${name ?? 'you'}.`)}
        </Text>
        {p.answer ? <Marked text={`“${p.answer}”`} marks={[p.answer]} /> : null}
        <Lines rows={[['Looked', moment(p.at)]]} />
        <Record rows={p.sha256 ? [['sha256', p.sha256]] : []} />
      </View>
      {p.picture ? <Shown path={p.picture} label="Picture of the page" /> : <NoPicture deleted={p.pictureDeleted} />}
    </Laid>
  )
}

/** Plain words on paper: a text to sign, a list of what waits. */
export function TextSheet({ children, label, more }: { children: ReactNode; label?: string; more?: 0 | 1 | 2 }) {
  const { wide } = useLayout()
  const pad = usePad()
  return (
    <Laid label={label} more={more}>
      <View style={{ paddingHorizontal: pad, paddingTop: wide ? 28 : 22, paddingBottom: wide ? 34 : 26 }}>{children}</View>
    </Laid>
  )
}


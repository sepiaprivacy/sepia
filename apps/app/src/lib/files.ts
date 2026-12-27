// Handing a file to the person: a browser download on web; on iOS/Android a file in the app's cache handed to the
// share sheet (Save to Files, AirDrop, email…). Used by the data export.

import { Platform } from 'react-native'
import { Directory, File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'

/** Web: save a Blob through a temporary object-URL link. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  } finally {
    // Give the browser a moment to start the download before the URL is revoked.
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

const exports = () => new Directory(Paths.cache, 'exports')

/**
 * Native: exports hold everything Sepia knows about a person, so none stays on the phone behind the copy they made. Gone
 * when the share sheet closes on iOS; on Android, where another app may still be reading it then, before the next one,
 * at the next start and on sign-out.
 */
export function clearExports(): void {
  if (Platform.OS === 'web') return
  try {
    const dir = exports()
    if (dir.exists) dir.delete()
  } catch {
    // tried again at the next start
  }
}

/** Native: an empty folder for one export, in the cache. */
export function exportsDir(): Directory {
  clearExports()
  const dir = exports()
  dir.create({ idempotent: true, intermediates: true })
  return dir
}

/** Native: open the share sheet for a saved file. Returns false when sharing is not available on this device. */
export async function shareFile(file: File, mimeType: string, title: string): Promise<boolean> {
  if (!(await Sharing.isAvailableAsync())) return false
  try {
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: title, UTI: mimeType === 'application/zip' ? 'public.zip-archive' : mimeType === 'text/plain' ? 'public.plain-text' : mimeType === 'image/png' ? 'public.png' : 'public.json' })
  } finally {
    if (Platform.OS === 'ios') clearExports()
  }
  return true
}

/** Text content to the person, on any platform (the mock export uses it). */
export async function deliverText(text: string, filename: string, mimeType: string): Promise<'download' | 'share' | 'saved'> {
  if (Platform.OS === 'web') {
    downloadBlob(new Blob([text], { type: mimeType }), filename)
    return 'download'
  }
  const file = new File(exportsDir(), filename)
  if (file.exists) file.delete()
  file.create()
  file.write(text)
  return (await shareFile(file, mimeType, filename)) ? 'share' : 'saved'
}

/** A picture already on screen, handed over byte for byte, so that its sha256 stays the one on record. */
export async function deliverPicture(uri: string, filename: string): Promise<void> {
  if (Platform.OS === 'web') return downloadBlob(await (await fetch(uri)).blob(), filename)
  const file = new File(exportsDir(), filename)
  if (file.exists) file.delete()
  file.create()
  file.write(Uint8Array.from(atob(uri.slice(uri.indexOf(',') + 1)), (ch) => ch.charCodeAt(0)))
  await shareFile(file, 'image/png', filename)
}

/** Bytes as an address an <Image> can show without asking anybody for them. In parts: a call takes only so many arguments. */
export function dataAddress(type: string, bytes: Uint8Array): string {
  // A multiple of three, so that the parts can be put together without padding in between.
  const part = 3 * 4096
  let out = ''
  for (let i = 0; i < bytes.length; i += part) out += btoa(String.fromCharCode(...bytes.subarray(i, i + part)))
  return `data:${type.split(';')[0]};base64,${out}`
}

/** `attachment; filename="sepia-export-….zip"` (or RFC 5987 filename*) -> the name, safe for a file system. */
export function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback
  const star = header.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i)?.[1]
  const plain = header.match(/filename\s*=\s*"?([^";]+)"?/i)?.[1]
  let name = star ? safeDecode(star.trim().replace(/^"|"$/g, '')) : plain?.trim()
  name = name?.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim()
  return name || fallback
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

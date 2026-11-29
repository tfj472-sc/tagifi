/**
 * Container, file name and share link of a short video. Pure (no DOM), so it is unit-tested with the captions.
 */

/**
 * MediaRecorder types in order of preference: MP4 first (Safari records only MP4; it is also what phones and
 * WhatsApp take most readily), then WebM (Chrome and Firefox).
 */
export const SHORT_MIME_TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'] as const

/** About 5 Mbit/s: sharp text at 720 x 1280, about 9 MB for 15 s. */
export const SHORT_BITS_PER_SECOND = 5_000_000

/** The first type the browser can record (MediaRecorder.isTypeSupported), or null when it can record none of them. */
export function pickShortMime(isSupported: (type: string) => boolean): string | null {
  for (const t of SHORT_MIME_TYPES) {
    try {
      if (isSupported(t)) return t
    } catch {
      // a browser that throws on an unknown type: try the next one
    }
  }
  return null
}

/** File extension of a recorded type: 'mp4' or 'webm'. */
export const shortExt = (mime: string): 'mp4' | 'webm' => (/mp4/i.test(mime) ? 'mp4' : 'webm')

/** "Sony WH-1000XM5 Kopfhörer" -> "sony-wh-1000xm5-kopfhorer": ASCII letters and digits, at most 40 characters. */
export function shortSlug(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return s || 'item'
}

/** tagifi-<slug>-short.mp4 | .webm */
export const shortFilename = (name: string, mime: string): string => `tagifi-${shortSlug(name)}-short.${shortExt(mime)}`

/** A WhatsApp click-to-chat link with no number (the user picks the chat): the caption line and the item's URL. */
export const whatsappShareUrl = (text: string, url: string): string => `https://wa.me/?text=${encodeURIComponent(text ? `${text} ${url}` : url)}`

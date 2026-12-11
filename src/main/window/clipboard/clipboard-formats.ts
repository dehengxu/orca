import { clipboard, nativeImage } from 'electron'

/**
 * Electron 43 is the last release that still runs on macOS 12 (Monterey); 44 and 45 require
 * Ventura (13). It also predates the W3C-style clipboard API: there is no ClipboardItem,
 * clipboard.read() returns no items, and clipboard.readText() is synchronous. These helpers keep
 * the reader and writer contract the rest of the app expects, served by Electron 43's calls.
 */

export type ClipboardFormatReader = {
  availableFormats: () => Promise<string[]>
  readBuffer: (format: string, assertByteLength?: (length: number) => void) => Promise<Buffer>
  has: (format: string) => Promise<boolean>
  readHtml: () => Promise<string>
  readText: () => Promise<string>
}

/** The macOS pasteboard types behind a MIME type. */
const OS_FORMAT_BY_MIME: Record<string, string[]> = {
  'text/plain': ['public.utf8-plain-text', 'public.plain-text'],
  'text/html': ['public.html'],
  'text/uri-list': ['public.file-url', 'NSFilenamesPboardType'],
  'image/png': ['public.png', 'Apple PNG pasteboard type'],
  'image/tiff': ['public.tiff'],
  'image/jpeg': ['public.jpeg']
}

/** The MIME type behind a macOS pasteboard type. */
const MIME_BY_OS_FORMAT: Record<string, string> = {
  'public.utf8-plain-text': 'text/plain',
  'public.plain-text': 'text/plain',
  'public.html': 'text/html',
  'public.file-url': 'text/uri-list',
  NSFilenamesPboardType: 'text/uri-list',
  'public.png': 'image/png',
  'Apple PNG pasteboard type': 'image/png',
  'public.tiff': 'image/tiff',
  'public.jpeg': 'image/jpeg'
}

function mimeFor(format: string): string | null {
  const known = MIME_BY_OS_FORMAT[format]
  if (known) {
    return known
  }
  return format.includes('/') ? format : null
}

function isImageFormat(format: string): boolean {
  const mime = mimeFor(format)
  return mime !== null && mime.startsWith('image/')
}

function readOsBuffer(format: string): Buffer {
  try {
    return clipboard.readBuffer(format)
  } catch {
    // The format is not on this pasteboard.
    return Buffer.alloc(0)
  }
}

async function readFormatBuffer(format: string): Promise<Buffer> {
  const mime = mimeFor(format)
  if (isImageFormat(format)) {
    const image = clipboard.readImage()
    return image.isEmpty() ? Buffer.alloc(0) : image.toPNG()
  }
  if (mime === 'text/plain') {
    return Buffer.from(clipboard.readText(), 'utf8')
  }
  if (mime === 'text/html') {
    return Buffer.from(clipboard.readHTML(), 'utf8')
  }
  const candidates = [format, ...(mime ? (OS_FORMAT_BY_MIME[mime] ?? []) : [])]
  for (const candidate of candidates) {
    const buffer = readOsBuffer(corrected(candidate))
    if (buffer.length > 0) {
      return buffer
    }
  }
  return Buffer.alloc(0)
}

function availableClipboardFormats(): string[] {
  const formats = new Set<string>(clipboard.availableFormats())
  for (const format of [...formats]) {
    const mime = MIME_BY_OS_FORMAT[format]
    if (mime) {
      formats.add(mime)
    }
  }
  return [...formats]
}

/**
 * Reads the clipboard at most once per request: on macOS each read waits on the pasteboard, and a
 * stalled source app holds the main process for every read.
 */
export function clipboardFormatSnapshot(): ClipboardFormatReader {
  let formats: Promise<string[]> | null = null
  const reads = new Map<string, Promise<Buffer>>()
  const availableFormats = (): Promise<string[]> =>
    formats ??= Promise.resolve(availableClipboardFormats())
  const read = (format: string): Promise<Buffer> => {
    const cached = reads.get(format)
    if (cached) {
      return cached
    }
    const pending = readFormatBuffer(format)
    reads.set(format, pending)
    return pending
  }
  return {
    availableFormats,
    readBuffer: async (format, assertByteLength) => {
      const buffer = await read(format)
      if (assertByteLength) {
        assertByteLength(buffer.length)
        return buffer
      }
      // A paste can carry more than one file list, so oversized bytes are dropped.
      return buffer.length > 256 * 1024 ? Buffer.alloc(0) : buffer
    },
    has: async (format) => {
      if (isImageFormat(format)) {
        return !clipboard.readImage().isEmpty()
      }
      if ((await read(format)).length > 0) {
        return true
      }
      const known = await availableFormats()
      return known.includes(format)
    },
    readHtml: async () => clipboard.readHTML(),
    readText: async () => clipboard.readText()
  }
}

export async function writeClipboardBuffer(format: string, buffer: Buffer): Promise<void> {
  const mime = mimeFor(format)
  const candidates = mime ? (OS_FORMAT_BY_MIME[mime] ?? [format]) : [format]
  for (const candidate of candidates) {
    try {
      clipboard.writeBuffer(candidate, buffer)
      return
    } catch {
      // Try the next spelling of the format.
    }
  }
}

export async function writeClipboardPng(buffer: Buffer): Promise<void> {
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) {
    throw new Error('Clipboard image could not be decoded')
  }
  clipboard.writeImage(image)
}

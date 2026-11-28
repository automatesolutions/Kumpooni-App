// Sealed proof (supabase/13-media-seals.sql). Every photo, video, and document gets a
// SHA-256 fingerprint and a server time stamp when it's saved. Opening it later makes the
// fingerprint again: if it's different, the file was changed after it was saved.
//
// For files from the phone's gallery, inspectFile() also looks inside for labels that AI
// tools and editing apps leave behind. Those are hints only. A file without labels can
// still be edited, so nothing here ever calls a file "real".
import {supabase} from '@/lib/supabase'
import type {Json} from '@/types/supabase'

export type SealBucket = 'repair-proof' | 'shop-chat' | 'shop-clips' | 'shop-claims'
export type SealSource = 'camera' | 'upload'
export type SealContext = 'repair' | 'slip' | 'chat' | 'claim'

/** What inspectFile() found inside an uploaded file. Every field is optional. */
export type FileChecks = {
  /** It carries Content Credentials (C2PA). */
  credentials?: boolean
  /** A label says AI made it or changed it. */
  ai?: boolean
  /** Where the AI label came from, like "Content Credentials" or "Midjourney". */
  ai_by?: string
  /** An editing app named in the file, like "Adobe Photoshop". */
  edited_with?: string
  /** The camera or phone, like "samsung SM-S928B". */
  camera?: string
  /** When the camera says it was taken, as written in the file (its clock, not ours). */
  taken?: string
}

export type Seal = {
  sha256: string
  bytes: number
  sealed_at: string
  source: SealSource
  context: SealContext
  checks: FileChecks
  located: boolean
  mine: boolean
  lat: number | null
  lng: number | null
}

/** The SHA-256 fingerprint of a file, as 64 lowercase hex characters. */
export async function sha256Hex(data: Blob | ArrayBuffer | Uint8Array): Promise<string> {
  const buffer =
    data instanceof Blob
      ? await data.arrayBuffer()
      : data instanceof Uint8Array
        ? data.slice().buffer
        : data
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

// ---------- Looking inside a file ----------

const EDITORS: [RegExp, string][] = [
  [/photoshop/i, 'Adobe Photoshop'],
  [/lightroom/i, 'Adobe Lightroom'],
  [/\bGIMP\b/, 'GIMP'],
  [/snapseed/i, 'Snapseed'],
  [/picsart/i, 'PicsArt'],
  [/\bcanva\b/i, 'Canva'],
  [/facetune/i, 'Facetune'],
  [/meitu/i, 'Meitu'],
  [/\bVSCO\b/, 'VSCO'],
  [/pixelmator/i, 'Pixelmator'],
  [/affinity photo/i, 'Affinity Photo'],
  [/photopea/i, 'Photopea'],
  [/remini/i, 'Remini'],
  [/fotor/i, 'Fotor'],
  [/capcut/i, 'CapCut'],
  [/photoroom/i, 'Photoroom'],
]

const AI_TOOLS: [RegExp, string][] = [
  [/trainedAlgorithmicMedia/, 'an AI label in the file'],
  [/c2pa\.ai_generative_training|c2pa\.ai_inference|"c2pa\.created".{0,200}trainedAlgorithmic/s, 'Content Credentials'],
  [/midjourney/i, 'Midjourney'],
  [/DALL[-·]?E/i, 'DALL-E'],
  [/stable[ -]?diffusion/i, 'Stable Diffusion'],
  [/novelai/i, 'NovelAI'],
  [/adobe firefly/i, 'Adobe Firefly'],
  [/comfyui/i, 'ComfyUI'],
  [/Steps: \d+, Sampler: /, 'Stable Diffusion'],
]

type Exif = {make?: string; model?: string; software?: string; taken?: string}

/** Reads the few EXIF fields we use from a TIFF block (the part after "Exif\0\0"). */
export function readExif(tiff: Uint8Array): Exif {
  const out: Exif = {}
  if (tiff.length < 8) return out
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const little = tiff[0] === 0x49 && tiff[1] === 0x49
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return out
  const u16 = (o: number) => view.getUint16(o, little)
  const u32 = (o: number) => view.getUint32(o, little)
  const ascii = (entry: number) => {
    const count = u32(entry + 4)
    const start = count <= 4 ? entry + 8 : u32(entry + 8)
    if (start + count > tiff.length) return undefined
    const text = String.fromCharCode(...tiff.subarray(start, start + count)).replace(/\0+$/, '').trim()
    return text || undefined
  }
  const readIfd = (offset: number, onTag: (tag: number, entry: number) => void) => {
    if (offset + 2 > tiff.length) return
    const n = u16(offset)
    for (let i = 0; i < n && offset + 2 + i * 12 + 12 <= tiff.length; i++) {
      const entry = offset + 2 + i * 12
      onTag(u16(entry), entry)
    }
  }
  try {
    let exifIfd = 0
    readIfd(u32(4), (tag, entry) => {
      if (tag === 0x010f) out.make = ascii(entry)
      else if (tag === 0x0110) out.model = ascii(entry)
      else if (tag === 0x0131) out.software = ascii(entry)
      else if (tag === 0x0132) out.taken ??= ascii(entry)
      else if (tag === 0x8769) exifIfd = u32(entry + 8)
    })
    if (exifIfd) {
      readIfd(exifIfd, (tag, entry) => {
        if (tag === 0x9003) out.taken = ascii(entry)
      })
    }
  } catch {
    // A broken EXIF block tells us nothing. Keep what we read.
  }
  return out
}

const latin1 = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
const startsWith = (bytes: Uint8Array, text: string, at = 0) =>
  [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0))

/** The metadata parts of a JPEG, PNG, or WebP: everything except the picture itself. */
export function metadataParts(bytes: Uint8Array): {text: string; exif: Uint8Array | null} {
  const parts: Uint8Array[] = []
  let exif: Uint8Array | null = null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // JPEG: segments until Start of Scan.
    let i = 2
    while (i + 4 <= bytes.length && bytes[i] === 0xff) {
      const marker = bytes[i + 1]
      if (marker === 0xda || marker === 0xd9) break
      const length = view.getUint16(i + 2)
      const data = bytes.subarray(i + 4, i + 2 + length)
      if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
        parts.push(data)
        if (marker === 0xe1 && !exif && startsWith(data, 'Exif\0\0')) exif = data.subarray(6)
      }
      i += 2 + length
    }
  } else if (startsWith(bytes, '\x89PNG')) {
    // PNG: every chunk but the picture data.
    let i = 8
    while (i + 12 <= bytes.length) {
      const length = view.getUint32(i)
      const type = latin1(bytes.subarray(i + 4, i + 8))
      const data = bytes.subarray(i + 8, i + 8 + length)
      if (type !== 'IDAT') {
        parts.push(data)
        if (type === 'eXIf' && !exif) exif = data
      }
      if (type === 'IEND') break
      i += 12 + length
    }
  } else if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) {
    // WebP: every chunk but the picture data.
    let i = 12
    while (i + 8 <= bytes.length) {
      const type = latin1(bytes.subarray(i, i + 4))
      const length = view.getUint32(i + 4, true)
      const data = bytes.subarray(i + 8, i + 8 + length)
      if (!['VP8 ', 'VP8L', 'ALPH', 'ANMF'].includes(type)) {
        parts.push(data)
        if (type === 'EXIF' && !exif) exif = startsWith(data, 'Exif\0\0') ? data.subarray(6) : data
      }
      i += 8 + length + (length % 2)
    }
  }
  return {text: parts.map(latin1).join('\n'), exif}
}

/** Looks inside a photo for AI labels, editing apps, and camera details. */
export function inspectBytes(bytes: Uint8Array): FileChecks {
  const {text, exif} = metadataParts(bytes)
  const checks: FileChecks = {}
  if (/jumb/.test(text) && /c2pa/.test(text)) checks.credentials = true

  const ai = AI_TOOLS.find(([re]) => re.test(text))
  if (ai) {
    checks.ai = true
    checks.ai_by = checks.credentials && ai[1] === 'an AI label in the file' ? 'Content Credentials' : ai[1]
  }

  const info = exif ? readExif(exif) : {}
  const creatorTool = /CreatorTool(?:>|=")([^<"]{1,120})/.exec(text)?.[1]
  const software = [info.software, creatorTool].filter(Boolean).join(' ')
  const editor = EDITORS.find(([re]) => re.test(software)) ?? EDITORS.find(([re]) => re.test(text))
  if (editor) checks.edited_with = editor[1]

  const camera = [info.make, info.model].filter(Boolean).join(' ')
  if (camera) checks.camera = camera.slice(0, 80)
  if (info.taken) checks.taken = info.taken.slice(0, 40)
  return checks
}

/** inspectBytes() for a File. PDFs and videos are not inspected. */
export async function inspectFile(file: Blob): Promise<FileChecks> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return {}
  try {
    return inspectBytes(new Uint8Array(await file.arrayBuffer()))
  } catch {
    return {}
  }
}

// ---------- Location ----------

const LOCATION_KEY = 'kumpooni.seal.location'

/** Whether this person turned on "Save where it was taken". Off until they do. */
export const sealLocationOn = () => {
  try {
    return localStorage.getItem(LOCATION_KEY) === 'on'
  } catch {
    return false
  }
}
export const setSealLocation = (on: boolean) => {
  try {
    localStorage.setItem(LOCATION_KEY, on ? 'on' : 'off')
  } catch {
    // Private mode. The switch works for this visit only.
  }
}

export type Place = {lat: number; lng: number; accuracy: number}

/** Where the phone is now, or null if it can't tell within 8 seconds. */
export function currentPlace(): Promise<Place | null> {
  if (!('geolocation' in navigator)) return Promise.resolve(null)
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(
      p => resolve({lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy}),
      () => resolve(null),
      {enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000},
    )
  })
}

// ---------- Making and reading seals ----------

export type SealInput = {
  bucket: SealBucket
  path: string
  /** The exact bytes that were uploaded. */
  blob: Blob
  source: SealSource
  context: SealContext
  checks?: FileChecks
  place?: Place | null
}

/**
 * Seals a file that was just uploaded. If sealing fails, the file stays and shows
 * "Not sealed", so a seal problem never loses someone's photo.
 */
export async function sealUpload({bucket, path, blob, source, context, checks = {}, place}: SealInput) {
  try {
    const sha = await sha256Hex(blob)
    const {error} = await supabase.rpc('seal_media', {
      p_bucket: bucket,
      p_path: path,
      p_sha256: sha,
      p_bytes: blob.size,
      p_mime: (blob.type || 'application/octet-stream').slice(0, 100),
      p_source: source,
      p_context: context,
      p_lat: place?.lat ?? null,
      p_lng: place?.lng ?? null,
      p_accuracy: place?.accuracy ?? null,
      p_checks: JSON.parse(JSON.stringify(checks)) as Json,
    })
    if (error) throw error
    return true
  } catch (e) {
    console.warn('Could not seal', path, e)
    return false
  }
}

export async function fetchSeal(bucket: SealBucket, path: string): Promise<Seal | null> {
  const {data, error} = await supabase.rpc('media_seal', {p_bucket: bucket, p_path: path})
  if (error) throw error
  const row = data?.[0]
  return row ? ({...row, bytes: Number(row.bytes), checks: (row.checks ?? {}) as FileChecks} as Seal) : null
}

/** Downloads the file and compares its fingerprint with the seal. */
export async function matchesSeal(url: string, seal: Seal): Promise<boolean> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Couldn't open the file (${response.status}).`)
  const blob = await response.blob()
  return blob.size === seal.bytes && (await sha256Hex(blob)) === seal.sha256
}

/** "Taken with Kumpooni's camera" or "Uploaded from a phone or computer". */
export const sourceLabel = (source: SealSource) =>
  source === 'camera' ? "Taken with Kumpooni's camera" : 'Uploaded from a phone or computer'

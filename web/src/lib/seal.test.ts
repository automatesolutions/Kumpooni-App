import {describe, expect, it} from 'vitest'
import {inspectBytes, metadataParts, readExif, sha256Hex} from './seal'

const enc = (s: string) => Array.from(s, c => c.charCodeAt(0))

/** A little-endian TIFF block with the given ASCII tags in IFD0. */
function tiff(tags: [number, string][], taken?: string) {
  const entries = tags.length + (taken ? 1 : 0)
  const ifdSize = 2 + entries * 12 + 4
  let dataAt = 8 + ifdSize
  const exifIfdAt = dataAt
  if (taken) dataAt += 2 + 12 + 4
  const out: number[] = [...enc('II'), 42, 0, 8, 0, 0, 0]
  const data: number[] = []
  const u16 = (n: number) => [n & 255, n >> 8]
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]
  const exifData: number[] = []
  out.push(...u16(entries))
  for (const [tag, value] of tags) {
    const bytes = [...enc(value), 0]
    out.push(...u16(tag), ...u16(2), ...u32(bytes.length), ...u32(dataAt + data.length))
    data.push(...bytes)
  }
  if (taken) out.push(...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifIfdAt))
  out.push(...u32(0))
  if (taken) {
    const bytes = [...enc(taken), 0]
    exifData.push(...u16(1), ...u16(0x9003), ...u16(2), ...u32(bytes.length), ...u32(dataAt + data.length), ...u32(0))
    data.push(...bytes)
  }
  return [...out, ...exifData, ...data]
}

/** A JPEG with the given APP segments and a fake picture after Start of Scan. */
function jpeg(segments: [number, number[]][], picture = 'GIMP inside the picture data') {
  const out = [0xff, 0xd8]
  for (const [marker, data] of segments) out.push(0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data)
  out.push(0xff, 0xda, 0, 2, ...enc(picture), 0xff, 0xd9)
  return new Uint8Array(out)
}

const exifSegment = (tags: [number, string][], taken?: string): [number, number[]] => [
  0xe1,
  [...enc('Exif\0\0'), ...tiff(tags, taken)],
]
const xmpSegment = (xmp: string): [number, number[]] => [0xe1, [...enc('http://ns.adobe.com/xap/1.0/\0'), ...enc(xmp)]]

describe('sha256Hex', () => {
  it('matches the standard SHA-256 of "abc"', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})

describe('readExif', () => {
  it('reads make, model, software, and when it was taken', () => {
    const t = new Uint8Array(
      tiff(
        [
          [0x010f, 'samsung'],
          [0x0110, 'SM-S928B'],
          [0x0131, 'S928BXXU1AXA1'],
        ],
        '2026:11:28 09:15:00',
      ),
    )
    expect(readExif(t)).toEqual({
      make: 'samsung',
      model: 'SM-S928B',
      software: 'S928BXXU1AXA1',
      taken: '2026:11:28 09:15:00',
    })
  })

  it('returns nothing for broken data', () => {
    expect(readExif(new Uint8Array([1, 2, 3]))).toEqual({})
    expect(readExif(new Uint8Array([...enc('II'), 42, 0, 255, 255, 255, 0]))).toEqual({})
  })
})

describe('inspectBytes', () => {
  it('finds the camera on a plain phone photo, and no warnings', () => {
    const file = jpeg([exifSegment([[0x010f, 'Apple'], [0x0110, 'iPhone 15']], '2026:11:28 09:15:00')], 'plain')
    expect(inspectBytes(file)).toEqual({camera: 'Apple iPhone 15', taken: '2026:11:28 09:15:00'})
  })

  it('names the editing app from EXIF Software', () => {
    const file = jpeg([exifSegment([[0x0131, 'Adobe Photoshop 25.0 (Windows)']])], 'plain')
    expect(inspectBytes(file).edited_with).toBe('Adobe Photoshop')
  })

  it('names the editing app from XMP CreatorTool', () => {
    const file = jpeg([xmpSegment('<x:xmpmeta><rdf:Description xmp:CreatorTool="Snapseed 2.0"/></x:xmpmeta>')])
    expect(inspectBytes(file).edited_with).toBe('Snapseed')
  })

  it('flags the IPTC label that AI image tools write', () => {
    const file = jpeg([
      xmpSegment(
        '<Iptc4xmpExt:DigitalSourceType>http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType>',
      ),
    ])
    expect(inspectBytes(file)).toMatchObject({ai: true, ai_by: 'an AI label in the file'})
  })

  it('flags Content Credentials that say AI made it', () => {
    const file = jpeg([
      [0xeb, [...enc('JP\0\0jumbc2pa'), ...enc('{"action":"c2pa.created","digitalSourceType":"trainedAlgorithmicMedia"}')]],
    ])
    expect(inspectBytes(file)).toMatchObject({credentials: true, ai: true, ai_by: 'Content Credentials'})
  })

  it('flags Stable Diffusion settings in a PNG', () => {
    const chunk = (type: string, data: number[]) => [0, 0, data.length >> 8, data.length & 255, ...enc(type), ...data, 0, 0, 0, 0]
    const png = new Uint8Array([
      ...[0x89, ...enc('PNG\r\n\x1a\n')],
      ...chunk('IHDR', new Array(13).fill(0)),
      ...chunk('tEXt', enc('parameters\0a car, Steps: 20, Sampler: Euler a')),
      ...chunk('IDAT', enc('Photoshop in picture data')),
      ...chunk('IEND', []),
    ])
    expect(inspectBytes(png)).toEqual({ai: true, ai_by: 'Stable Diffusion'})
  })

  it("doesn't read app names out of the picture data", () => {
    expect(inspectBytes(jpeg([]))).toEqual({})
    expect(metadataParts(jpeg([])).text).toBe('')
  })

  it('reads WebP metadata chunks', () => {
    const xmp = enc('<xmp:CreatorTool>Canva</xmp:CreatorTool>')
    const body = [...enc('WEBP'), ...enc('XMP '), xmp.length, 0, 0, 0, ...xmp]
    const webp = new Uint8Array([...enc('RIFF'), body.length, 0, 0, 0, ...body])
    expect(inspectBytes(webp).edited_with).toBe('Canva')
  })
})

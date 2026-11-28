// Row level security tests for 13-media-seals.sql: only the uploader can seal a file,
// nobody can change or delete a seal, and the location stays with the person who took it.
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {openDb, openPglite, person, type Db, type Row} from './harness'

const OWNER = person(51, 'owner@example.com')
const OTHER = person(52, 'other@example.com')
const FILES = ['1-schema.sql', '3-repair-proof.sql', '13-media-seals.sql']
const HASH = 'a'.repeat(64)

describe.skipIf(!openPglite)('media seals row level security', () => {
  let db: Db
  let as: Awaited<ReturnType<typeof openDb>>['as']
  let q: <T = Row>(text: string, params?: unknown[]) => Promise<T[]>
  let fileId: string

  /** Puts a file in storage as if this person uploaded it. */
  const putObject = (who: typeof OWNER, path: string, size = 1000) =>
    q(`insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ('repair-proof', $1, $2, $3, $4)`, [
      path,
      who.id,
      who.id,
      JSON.stringify({size}),
    ])
  const seal = (who: typeof OWNER | null, path: string, extra: {bytes?: number; lat?: number; lng?: number} = {}) =>
    as(who, () =>
      q(
        `select public.seal_media('repair-proof', $1, $2, $3, 'image/jpeg', 'camera', 'repair', $4, $5, 12, '{}') as at`,
        [path, HASH, extra.bytes ?? 1000, extra.lat ?? null, extra.lng ?? null],
      ),
    )
  const read = (who: typeof OWNER | null, path: string) =>
    as(who, () => q<Row>(`select * from public.media_seal('repair-proof', $1)`, [path]))

  beforeAll(async () => {
    ;({db, as, q} = await openDb(FILES, [OWNER, OTHER]))
    fileId = (
      await as(OWNER, () =>
        q<{id: string}>(`insert into public.repair_files (shop_name, problem) values ('Shop', 'Brakes') returning id`),
      )
    )[0].id
  })
  afterAll(() => db?.close())

  it('seals a file the caller uploaded, with the server time', async () => {
    const path = `${OWNER.id}/${fileId}/one.jpg`
    await putObject(OWNER, path)
    const [{at}] = (await seal(OWNER, path, {lat: 10.67, lng: 122.95})) as {at: string}[]
    expect(at).toBeTruthy()
    const [row] = await read(OWNER, path)
    expect(row).toMatchObject({sha256: HASH, source: 'camera', located: true, mine: true, lat: 10.67, lng: 122.95})
  })

  it("won't seal someone else's upload, a missing file, or the wrong size", async () => {
    const path = `${OWNER.id}/${fileId}/two.jpg`
    await putObject(OWNER, path)
    await expect(seal(OTHER, path)).rejects.toThrow(/not_uploaded/)
    await expect(seal(OWNER, `${OWNER.id}/${fileId}/missing.jpg`)).rejects.toThrow(/not_uploaded/)
    await expect(seal(OWNER, path, {bytes: 999})).rejects.toThrow(/wrong_size/)
    await expect(seal(null, path)).rejects.toThrow()
  })

  it("can't be replaced, changed, or deleted", async () => {
    const path = `${OWNER.id}/${fileId}/three.jpg`
    await putObject(OWNER, path)
    await seal(OWNER, path)
    await expect(seal(OWNER, path)).rejects.toThrow(/already_sealed/)
    await expect(as(OWNER, () => q(`update public.media_seals set sha256 = $1`, ['b'.repeat(64)]))).rejects.toThrow()
    await expect(as(OWNER, () => q(`delete from public.media_seals`))).rejects.toThrow()
    await expect(
      as(OWNER, () =>
        q(
          `insert into public.media_seals (bucket, path, sha256, bytes, mime, source, context) values ('repair-proof', 'x', $1, 1, 'image/jpeg', 'camera', 'repair')`,
          [HASH],
        ),
      ),
    ).rejects.toThrow()
  })

  it('hides the location from everyone but the person who took it', async () => {
    const path = `${OWNER.id}/${fileId}/one.jpg`
    const [row] = await read(OTHER, path)
    expect(row).toMatchObject({sha256: HASH, located: true, mine: false, lat: null, lng: null})
    expect(await as(OTHER, () => q(`select * from public.media_seals`))).toHaveLength(0)
  })

  it('lets signed-out visitors read seals only for photos on a job slip', async () => {
    const path = `${OWNER.id}/${fileId}/one.jpg`
    expect(await read(null, path)).toHaveLength(0)
    await as(OWNER, async () => {
      await q(`insert into public.attachments (file_id, kind, storage_path) values ($1, 'before_photo', $2)`, [
        fileId,
        path,
      ])
      await q(`insert into public.job_slips (file_id, job_text) values ($1, 'Brakes')`, [fileId])
    })
    const [row] = await read(null, path)
    expect(row).toMatchObject({sha256: HASH, mine: false, lat: null})
  })
})

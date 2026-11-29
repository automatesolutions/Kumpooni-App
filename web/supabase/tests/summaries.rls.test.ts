// Row level security tests for 15-chat-summaries.sql: Pooni summaries of a chat are read by
// the two sides of the chat, and only the summarize-chat function (service role) writes them.
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {openDb, openPglite, person, type Db, type Row} from './harness'

const OWNER = person(71, 'owner@example.com')
const GUEST = person(72, 'guest@example.com')
const CUSTOMER = person(73, 'customer@example.com')
const STRANGER = person(74, 'stranger@example.com')
const ALL = [OWNER, GUEST, CUSTOMER, STRANGER]

const FILES = [
  '1-schema.sql',
  '3-repair-proof.sql',
  '4-more-repairs.sql',
  '6-top-shops.sql',
  '7-business.sql',
  '8-business-crm.sql',
  '9-business-chat.sql',
  '10-business-tasks.sql',
  '11-business-huddles.sql',
  '12-business-clips.sql',
  '13-media-seals.sql',
  '14-customer-chat.sql',
  '15-chat-summaries.sql',
]

describe.skipIf(!openPglite)('chat summaries row level security', () => {
  let db: Db
  let as: Awaited<ReturnType<typeof openDb>>['as']
  let q: <T = Row>(text: string, params?: unknown[]) => Promise<T[]>
  let shop: string
  let chat: string

  const seen = (who: typeof OWNER | null) =>
    as(who, async () => (await q(`select id from public.chat_summaries where channel_id = $1`, [chat])).length)

  beforeAll(async () => {
    ;({db, as, q} = await openDb(FILES, ALL))
    shop = await as(
      OWNER,
      async () => (await q<{id: string}>(`select public.create_shop('Test', 'Bacolod', '{motorcycle}') as id`))[0].id,
    )
    await db.query(`insert into public.shop_members (org_id, user_id, role) values ($1, $2, 'guest')`, [shop, GUEST.id])
    ;[{id: chat}] = await as(CUSTOMER, () => q<{id: string}>(`select public.start_customer_chat($1, true) as id`, [shop]))
    // The edge function writes with the service role.
    await db.exec('set role service_role')
    await db.query(
      `insert into public.chat_summaries (channel_id, org_id, created_by, up_to, lines, model, summary)
       values ($1, $2, $3, now(), 4, 'claude-haiku-5-5', 'The shop will check the brakes.')`,
      [chat, shop, CUSTOMER.id],
    )
    await db.exec('reset role')
  }, 120_000)
  afterAll(() => db?.close())

  it('shows a summary to the customer and the shop team only', async () => {
    expect(await seen(CUSTOMER)).toBe(1)
    expect(await seen(OWNER)).toBe(1)
    expect(await seen(GUEST)).toBe(0)
    expect(await seen(STRANGER)).toBe(0)
    await expect(seen(null)).rejects.toThrow()
  })

  it("doesn't let people in the app write, change, or delete summaries", async () => {
    await expect(
      as(CUSTOMER, () =>
        q(
          `insert into public.chat_summaries (channel_id, org_id, up_to, lines, model, summary)
           values ($1, $2, now(), 1, 'x', 'Made up')`,
          [chat, shop],
        ),
      ),
    ).rejects.toThrow()
    await expect(as(OWNER, () => q(`update public.chat_summaries set summary = 'Changed'`))).rejects.toThrow()
    await expect(as(CUSTOMER, () => q(`delete from public.chat_summaries`))).rejects.toThrow()
  })

  it('keeps the daily limits for the server only', async () => {
    await expect(as(CUSTOMER, () => q(`select * from public.pooni_summary_room($1)`, [CUSTOMER.id]))).rejects.toThrow()
    await db.exec('set role service_role')
    const [room] = await q<{person_left: number; app_left: number}>(`select * from public.pooni_summary_room($1)`, [
      CUSTOMER.id,
    ])
    await db.exec('reset role')
    expect(room).toEqual({person_left: 9, app_left: 299})
  })
})

// Row level security tests for 14-customer-chat.sql: customers talk to shops, set meetings,
// and their words become transcripts that only the two sides can read or search.
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {openDb, openPglite, person, type Db, type Row} from './harness'

const OWNER = person(61, 'owner@example.com') // owner of the shop
const MEMBER = person(62, 'member@example.com')
const GUEST = person(63, 'guest@example.com')
const CUSTOMER = person(64, 'customer@example.com')
const STRANGER = person(65, 'stranger@example.com')
const ALL = [OWNER, MEMBER, GUEST, CUSTOMER, STRANGER]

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
]

describe.skipIf(!openPglite)('customer chats row level security', () => {
  let db: Db
  let as: Awaited<ReturnType<typeof openDb>>['as']
  let q: <T = Row>(text: string, params?: unknown[]) => Promise<T[]>
  let shop: string
  let chat: string

  const send = (who: typeof OWNER, channel: string, body: string) =>
    as(who, async () =>
      (
        await q<{id: string}>(`insert into public.chat_messages (channel_id, body) values ($1, $2) returning id`, [
          channel,
          body,
        ])
      )[0].id,
    )
  const canSee = (who: typeof OWNER, channel: string) =>
    as(who, async () => (await q(`select id from public.chat_messages where channel_id = $1`, [channel])).length)

  beforeAll(async () => {
    ;({db, as, q} = await openDb(FILES, ALL))
    shop = await as(
      OWNER,
      async () => (await q<{id: string}>(`select public.create_shop('Test', 'Bacolod', '{motorcycle}') as id`))[0].id,
    )
    await db.query(`insert into public.shop_members (org_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'guest')`, [
      shop,
      MEMBER.id,
      GUEST.id,
    ])
  }, 120_000)
  afterAll(() => db?.close())

  it('needs consent the first time, then reuses the same chat', async () => {
    await expect(as(CUSTOMER, () => q(`select public.start_customer_chat($1)`, [shop]))).rejects.toThrow(
      /consent_needed/,
    )
    ;[{id: chat}] = await as(CUSTOMER, () =>
      q<{id: string}>(`select public.start_customer_chat($1, true) as id`, [shop]),
    )
    const [{id: again}] = await as(CUSTOMER, () =>
      q<{id: string}>(`select public.start_customer_chat($1) as id`, [shop]),
    )
    expect(again).toBe(chat)
    await expect(as(null, () => q(`select public.start_customer_chat($1, true)`, [shop]))).rejects.toThrow()
  })

  it('stops unverified shops when the setting is off', async () => {
    await q(`update public.business_settings set customer_chat_unverified = false`)
    await expect(as(STRANGER, () => q(`select public.start_customer_chat($1, true)`, [shop]))).rejects.toThrow(
      /shop_not_verified/,
    )
    const [row] = await as(null, () => q<{messaging: boolean}>(`select * from public.public_shop($1)`, [shop]))
    expect(row.messaging).toBe(false)
    await q(`update public.business_settings set customer_chat_unverified = true`)
  })

  it('lets the customer and the shop read it, but not guests or strangers', async () => {
    await send(CUSTOMER, chat, 'My brakes squeak')
    await send(MEMBER, chat, 'Bring it in Saturday')
    expect(await canSee(CUSTOMER, chat)).toBe(2)
    expect(await canSee(OWNER, chat)).toBe(2)
    expect(await canSee(MEMBER, chat)).toBe(2)
    expect(await canSee(GUEST, chat)).toBe(0)
    expect(await canSee(STRANGER, chat)).toBe(0)
    await expect(send(STRANGER, chat, 'hi')).rejects.toThrow(/row-level security/)
    await expect(send(GUEST, chat, 'hi')).rejects.toThrow(/row-level security/)
  })

  it("doesn't let the customer see the shop's team channels", async () => {
    const [{id: general}] = await q<{id: string}>(
      `select id from public.chat_channels where org_id = $1 and name = 'general'`,
      [shop],
    )
    expect(await canSee(CUSTOMER, general)).toBe(0)
    const visible = await as(CUSTOMER, () => q<{id: string}>(`select id from public.my_chat_channels($1)`, [shop]))
    expect(visible).toHaveLength(0)
    const inbox = await as(CUSTOMER, () => q<{id: string; shop_name: string}>(`select * from public.my_customer_chats()`))
    expect(inbox).toMatchObject([{id: chat, shop_name: 'Test'}])
  })

  it("won't let a shop admin delete the customer's message", async () => {
    const id = await send(CUSTOMER, chat, 'The quote was 2,000 pesos')
    await expect(
      as(OWNER, () => q(`update public.chat_messages set deleted_at = now() where id = $1`, [id])),
    ).rejects.toThrow(/not_yours/)
    await as(CUSTOMER, () => q(`update public.chat_messages set deleted_at = now() where id = $1`, [id]))
  })

  it("shows the customer the shop's names, and the shop the customer's", async () => {
    const forCustomer = await as(CUSTOMER, () => q<{user_id: string; role: string}>(`select * from public.chat_people($1)`, [shop]))
    expect(forCustomer.map(p => p.user_id)).toEqual(expect.arrayContaining([OWNER.id, MEMBER.id, CUSTOMER.id]))
    const forShop = await as(MEMBER, () => q<{user_id: string; role: string}>(`select * from public.chat_people($1)`, [shop]))
    expect(forShop.find(p => p.user_id === CUSTOMER.id)?.role).toBe('customer')
    expect(await as(STRANGER, () => q(`select * from public.chat_people($1)`, [shop]))).toHaveLength(0)
  })

  it('lets both sides set and cancel meetings, in the future only', async () => {
    const [m] = await as(CUSTOMER, () =>
      q<{id: string; org_id: string; created_by: string}>(
        `insert into public.chat_meetings (channel_id, starts_at, minutes, title) values ($1, now() + interval '1 day', 30, 'Brake check') returning id, org_id, created_by`,
        [chat],
      ),
    )
    expect(m).toMatchObject({org_id: shop, created_by: CUSTOMER.id})
    await expect(
      as(CUSTOMER, () =>
        q(`insert into public.chat_meetings (channel_id, starts_at) values ($1, now() - interval '1 day')`, [chat]),
      ),
    ).rejects.toThrow(/bad_meeting_time/)
    await as(MEMBER, () => q(`update public.chat_meetings set canceled_at = now() where id = $1`, [m.id]))
    await expect(
      as(STRANGER, () => q(`insert into public.chat_meetings (channel_id, starts_at) values ($1, now() + interval '1 day')`, [chat])),
    ).rejects.toThrow(/row-level security/)
  })

  it('takes call lines only from someone in the call who turned on transcribing', async () => {
    const [{huddle_id}] = await as(CUSTOMER, () => q<{huddle_id: string}>(`select * from public.join_huddle($1)`, [chat]))
    const say = (who: typeof OWNER, text: string) =>
      as(who, () =>
        q(`insert into public.chat_transcripts (channel_id, source, huddle_id, text, lang) values ($1, 'call', $2, $3, 'en-PH')`, [
          chat,
          huddle_id,
          text,
        ]),
      )
    await expect(say(CUSTOMER, 'Hello')).rejects.toThrow(/not_transcribing/)
    await as(CUSTOMER, () => q(`select public.set_huddle_transcribing($1, true)`, [huddle_id]))
    await say(CUSTOMER, 'The rear brake pads are worn out, replace them for 1500')
    await expect(say(MEMBER, 'Not in the call')).rejects.toThrow(/not_transcribing/)
    const lines = await as(OWNER, () => q<{speaker_id: string}>(`select * from public.chat_transcripts where channel_id = $1`, [chat]))
    expect(lines).toHaveLength(1)
    expect(lines[0].speaker_id).toBe(CUSTOMER.id)
    expect(await as(GUEST, () => q(`select * from public.chat_transcripts`))).toHaveLength(0)
  })

  it('builds the record and searches it for the two sides only', async () => {
    const record = await as(CUSTOMER, () => q<{kind: string; text: string}>(`select * from public.conversation_record($1)`, [chat]))
    expect(record.map(r => r.kind)).toEqual(expect.arrayContaining(['message', 'meeting', 'call']))
    expect(await as(STRANGER, () => q(`select * from public.conversation_record($1)`, [chat]))).toHaveLength(0)

    const hits = await as(CUSTOMER, () =>
      q<{text: string; shop_name: string}>(`select * from public.search_conversations('how much for the brake pads?')`),
    )
    expect(hits[0]).toMatchObject({shop_name: 'Test'})
    expect(hits.map(h => h.text).join(' ')).toMatch(/pads/)
    expect(await as(STRANGER, () => q(`select * from public.search_conversations('brake pads')`))).toHaveLength(0)
  })
})

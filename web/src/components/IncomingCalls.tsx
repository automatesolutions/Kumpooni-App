// "Maria is calling" on every page. Shop teams see calls from customers, and customers see
// calls from shops, so nobody has to sit on the Chat page to catch a call. Mounted in Layout.
import React from 'react'
import {useNavigate} from 'react-router-dom'
import {Phone, X} from '@/components/icons'
import {businessError} from '@/lib/business'
import {channelLabel} from '@/lib/chat'
import {joinHuddle, useHuddleStore} from '@/lib/huddle'
import {useMyShopsQuery} from '@/state/queries/business'
import {useChatChannelsQuery, useChatPeopleQuery} from '@/state/queries/chat'
import {useMyCustomerChatsQuery} from '@/state/queries/customerChat'
import {useShopHuddlesQuery} from '@/state/queries/huddles'
import {useSession, useUserId} from '@/state/session'
import {toast} from '@/stores/ui'
import type {ShopHuddle} from '@/types/business'
import {Button} from './ui'

type Ring = {key: string; orgId: string; channelId: string; who: string; place: string; link: string}

export function IncomingCalls() {
  const {session, isGuest} = useSession()
  const userId = useUserId()
  const signedIn = !!session && !isGuest
  const {data: shops} = useMyShopsQuery(signedIn ? userId : '')
  const {data: chats} = useMyCustomerChatsQuery(signedIn)
  const inCall = useHuddleStore(s => s.status !== 'idle')
  const [rings, setRings] = React.useState<Record<string, Ring>>({})
  const [dismissed, setDismissed] = React.useState<string[]>([])
  const report = React.useCallback((source: string, list: Ring[]) => {
    setRings(all => {
      const next = Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(`${source}:`)))
      for (const r of list) next[`${source}:${r.key}`] = r
      return next
    })
  }, [])
  if (!signedIn) return null

  const staffShops = (shops ?? []).filter(s => s.role !== 'guest').slice(0, 3)
  const recentChats = (chats ?? []).slice(0, 5)
  const shown = inCall ? [] : Object.values(rings).filter(r => !dismissed.includes(r.key))

  return (
    <>
      {staffShops.map(s => (
        <ShopWatcher key={s.id} orgId={s.id} shopName={s.name} userId={userId} report={report} />
      ))}
      {recentChats.map(c => (
        <CustomerWatcher
          key={c.id}
          orgId={c.org_id}
          channelId={c.id}
          shopName={c.shop_name}
          userId={userId}
          report={report}
        />
      ))}
      {shown.length > 0 && (
        <div className="ring-stack" role="region" aria-label="Incoming calls">
          {shown.slice(0, 2).map(r => (
            <RingCard key={r.key} ring={r} userId={userId} onDismiss={() => setDismissed(d => [...d, r.key])} />
          ))}
        </div>
      )}
    </>
  )
}

function liveFor(huddles: ShopHuddle[] | undefined, userId: string) {
  return (huddles ?? []).filter(h => h.people.length > 0 && !h.people.includes(userId))
}

/** Calls from customers to one shop. */
function ShopWatcher({
  orgId,
  shopName,
  userId,
  report,
}: {
  orgId: string
  shopName: string
  userId: string
  report: (source: string, list: Ring[]) => void
}) {
  const {data: huddles} = useShopHuddlesQuery(orgId)
  const {data: channels} = useChatChannelsQuery(orgId)
  const {data: people = []} = useChatPeopleQuery(orgId)
  const list = React.useMemo(
    () =>
      liveFor(huddles, userId).flatMap(h => {
        const channel = channels?.find(c => c.id === h.channel_id && c.kind === 'customer')
        if (!channel || channel.customer_id === userId) return []
        return [
          {
            key: h.huddle_id,
            orgId,
            channelId: h.channel_id,
            who: channelLabel(channel, people),
            place: shopName,
            link: `/business/chat?shop=${orgId}&c=${h.channel_id}`,
          },
        ]
      }),
    [huddles, channels, people, userId, orgId, shopName],
  )
  React.useEffect(() => report(`shop-${orgId}`, list), [list, orgId, report])
  React.useEffect(() => () => report(`shop-${orgId}`, []), [orgId, report])
  return null
}

/** Calls from a shop to this customer. */
function CustomerWatcher({
  orgId,
  channelId,
  shopName,
  userId,
  report,
}: {
  orgId: string
  channelId: string
  shopName: string
  userId: string
  report: (source: string, list: Ring[]) => void
}) {
  const {data: huddles} = useShopHuddlesQuery(orgId)
  const list = React.useMemo(
    () =>
      liveFor(huddles, userId)
        .filter(h => h.channel_id === channelId)
        .map(h => ({key: h.huddle_id, orgId, channelId, who: shopName, place: 'you', link: `/messages/${channelId}`})),
    [huddles, userId, channelId, orgId, shopName],
  )
  React.useEffect(() => report(`chat-${channelId}`, list), [list, channelId, report])
  React.useEffect(() => () => report(`chat-${channelId}`, []), [channelId, report])
  return null
}

function RingCard({ring, userId, onDismiss}: {ring: Ring; userId: string; onDismiss: () => void}) {
  const navigate = useNavigate()
  const [busy, setBusy] = React.useState(false)
  const answer = async () => {
    setBusy(true)
    try {
      navigate(ring.link)
      await joinHuddle({orgId: ring.orgId, channelId: ring.channelId, label: ring.who, userId, customer: true})
    } catch (e) {
      toast(businessError(e, "We couldn't join the call. Try again."), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ring" role="alert">
      <span className="ring__icon" aria-hidden>
        <Phone size={20} />
      </span>
      <p className="ring__text">
        <span className="strong">{ring.who} is calling</span>
        <small>{ring.place === 'you' ? 'From their shop on Kumpooni' : `Your shop ${ring.place}`}</small>
      </p>
      <Button size="sm" onClick={answer} loading={busy}>
        Join
      </Button>
      <button type="button" className="icon-btn" aria-label={`Ignore the call from ${ring.who}`} onClick={onDismiss}>
        <X size={18} />
      </button>
    </div>
  )
}

// The customer's side of talking to shops (supabase/14-customer-chat.sql):
// /shop/:id, a shop's public page; /messages, the inbox; /messages/:id, one chat.
import React from 'react'
import {Link, useNavigate, useParams, useSearchParams} from 'react-router-dom'
import {CalendarDays, ChevronLeft, ChevronRight, Copy, MessageCircle, Store} from '@/components/icons'
import {ChatThread} from '@/components/ChatThread'
import {MeetingButton, MeetingsBar, RecordButton} from '@/components/ChatTools'
import {ContactShop} from '@/components/ContactShop'
import {HuddleButton} from '@/components/Huddle'
import {categoryLabel} from '@/lib/business'
import {formatDate} from '@/lib/format'
import {useMyShopsQuery} from '@/state/queries/business'
import {useChatPeopleQuery, useChatRealtime} from '@/state/queries/chat'
import {useMyCustomerChatsQuery, usePublicShopQuery} from '@/state/queries/customerChat'
import {useSession, useUserId} from '@/state/session'
import {toast} from '@/stores/ui'
import {CardSkeletons, EmptyState, ErrorState, PageHead, Spinner} from '@/components/ui'
import {VerificationBadge} from './business/shared'

export const shopPageUrl = (orgId: string) => `${window.location.origin}/shop/${orgId}`

/** A shop's page on Kumpooni. Anyone can open it, and customers message the shop from here. */
export function ShopPage() {
  const {id = ''} = useParams()
  const {data: shop, isLoading, error, refetch} = usePublicShopQuery(id)
  const userId = useUserId()
  const {data: mine} = useMyShopsQuery(userId)
  const own = mine?.some(s => s.id === id)

  if (isLoading) return <Spinner />
  if (error)
    return (
      <div className="container page">
        <ErrorState error={error} onRetry={refetch} />
      </div>
    )
  if (!shop)
    return (
      <div className="container page">
        <EmptyState icon={<Store size={28} />} title="Shop not found">
          This link may be wrong, or the shop left Kumpooni. <Link to="/nearby">Find shops near you</Link>.
        </EmptyState>
      </div>
    )

  return (
    <div className="container page" style={{maxWidth: 720}}>
      <PageHead back={{to: '/nearby', label: 'Top shops'}} title={shop.name} />
      <section className="card card--pad stack" style={{gap: 'var(--space-4)'}}>
        <div className="row row--between" style={{alignItems: 'flex-start', flexWrap: 'wrap'}}>
          <p className="muted">
            {[shop.city, shop.categories.map(c => categoryLabel(c as Parameters<typeof categoryLabel>[0])).join(', ')].filter(Boolean).join(' · ')}
          </p>
          <VerificationBadge status={shop.verification_status} />
        </div>
        {shop.verification_status !== 'verified' && (
          <p className="small" style={{color: 'var(--warn)'}}>
            Kumpooni hasn't confirmed who runs this shop yet. Don't send money or personal documents until it's
            verified.
          </p>
        )}
        <ContactShop orgId={shop.id} shopName={shop.name} messaging={shop.messaging} />
        <p className="small muted">
          Message the shop, call it here in Kumpooni, or set a meeting. Everything stays in your repair history, so
          Pooni can remind you later what was agreed.
        </p>
      </section>
      {own && (
        <section className="card card--pad stack" style={{gap: 'var(--space-2)', marginTop: 'var(--space-4)'}}>
          <h2 style={{fontSize: 'var(--text-md)'}}>This is your shop's page</h2>
          <p className="small muted">
            Share this link on Facebook or Messenger so customers can message and call you here. To try it yourself,
            tap Message above.
          </p>
          <div>
            <CopyLink url={shopPageUrl(shop.id)} />
          </div>
        </section>
      )}
    </div>
  )
}

export function CopyLink({url, label = 'Copy the link'}: {url: string; label?: string}) {
  return (
    <button
      type="button"
      className="btn btn--secondary btn--sm"
      onClick={() =>
        void navigator.clipboard
          .writeText(url)
          .then(() => toast('Link copied.'))
          .catch(() => toast(url))
      }>
      <Copy size={16} aria-hidden /> {label}
    </button>
  )
}

/** The customer's chats with shops. */
export function MessagesPage() {
  const {data: chats, isLoading, error, refetch} = useMyCustomerChatsQuery()
  return (
    <div className="container page" style={{maxWidth: 720}}>
      <PageHead
        back={{to: '/account', label: 'Account'}}
        title="Messages"
        description="Your chats, calls, and meetings with shops."
      />
      {isLoading ? (
        <CardSkeletons count={3} height={72} />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : !chats?.length ? (
        <EmptyState icon={<MessageCircle size={28} />} title="No chats yet">
          Find a shop in <Link to="/nearby">Top shops</Link>, or open a shop's Kumpooni link, then tap Message.
        </EmptyState>
      ) : (
        <ul className="card menu inbox">
          {chats.map(c => (
            <li key={c.id}>
              <Link to={`/messages/${c.id}`}>
                <Store size={22} aria-hidden />
                <span>
                  <span className="strong">{c.shop_name}</span>
                  <small>
                    {c.next_meeting_at
                      ? `Meeting ${formatDate(c.next_meeting_at, 'ddd, D MMM · h:mm A')}`
                      : (c.last_body ?? 'No messages yet')}
                  </small>
                </span>
                {c.unread > 0 && (
                  <span className="biz-nav__count" aria-label={`${c.unread} unread`}>
                    {c.unread}
                  </span>
                )}
                <ChevronRight size={18} aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** One chat with a shop. ?call=1 starts a call, ?meet=1 opens Set a meeting. */
export function MessageThreadPage() {
  const {id = ''} = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const {isGuest} = useSession()
  const {data: chats, isLoading, error, refetch} = useMyCustomerChatsQuery()
  const chat = chats?.find(c => c.id === id)
  const orgId = chat?.org_id ?? ''
  const {data: people = []} = useChatPeopleQuery(orgId)
  useChatRealtime(orgId)
  const autoCall = params.get('call') === '1'
  const autoMeet = params.get('meet') === '1'

  // Clear ?call and ?meet so a reload doesn't call again.
  React.useEffect(() => {
    if (!autoCall && !autoMeet) return
    const t = window.setTimeout(() => setParams({}, {replace: true}), 1500)
    return () => window.clearTimeout(t)
  }, [autoCall, autoMeet, setParams])

  if (isLoading) return <Spinner />
  if (error)
    return (
      <div className="container page">
        <ErrorState error={error} onRetry={refetch} />
      </div>
    )
  if (!chat || isGuest)
    return (
      <div className="container page">
        <EmptyState icon={<MessageCircle size={28} />} title="Chat not found">
          It may belong to another account. <Link to="/messages">See your messages</Link>.
        </EmptyState>
      </div>
    )

  return (
    <div className="container page msg-page">
      <section className="chat-main" aria-label={`Chat with ${chat.shop_name}`}>
        <header className="chat-main__head">
          <button type="button" className="icon-btn" aria-label="Back to messages" onClick={() => navigate('/messages')}>
            <ChevronLeft size={20} />
          </button>
          <div className="chat-main__title">
            <h2>
              <Link to={`/shop/${chat.org_id}`} className="link-plain">
                {chat.shop_name}
              </Link>
            </h2>
            <p className="xsmall muted">
              {chat.verification_status === 'verified' ? 'Verified shop' : 'Not verified yet'}
            </p>
          </div>
          <HuddleButton orgId={chat.org_id} channelId={chat.id} label={chat.shop_name} customer autoStart={autoCall} />
          <MeetingButtonAuto channelId={chat.id} label={chat.shop_name} auto={autoMeet} />
          <RecordButton channelId={chat.id} label={chat.shop_name} />
        </header>
        <MeetingsBar channelId={chat.id} />
        <ChatThread
          orgId={chat.org_id}
          channelId={chat.id}
          people={people}
          canModerate={false}
          placeholder={`Message ${chat.shop_name}`}
          emptyText={`Say hello, describe the problem, or send a photo or clip. Only you and ${chat.shop_name}'s team can see this chat.`}
        />
      </section>
    </div>
  )
}

/** MeetingButton that opens by itself once, for "Set a meeting" on a shop's page. */
function MeetingButtonAuto({channelId, label, auto}: {channelId: string; label: string; auto: boolean}) {
  const ref = React.useRef<HTMLSpanElement>(null)
  const done = React.useRef(false)
  React.useEffect(() => {
    if (!auto || done.current) return
    done.current = true
    ref.current?.querySelector('button')?.click()
  }, [auto])
  return (
    <span ref={ref} style={{display: 'contents'}}>
      <MeetingButton channelId={channelId} label={label} />
    </span>
  )
}

/** A link to the inbox with the unread count, for the Account page. */
export function MessagesLink() {
  const {session, isGuest} = useSession()
  const {data: chats} = useMyCustomerChatsQuery(!!session && !isGuest)
  const unread = (chats ?? []).reduce((n, c) => n + c.unread, 0)
  const meetings = (chats ?? []).filter(c => c.next_meeting_at).length
  return (
    <Link to="/messages" className="biz-tool">
      <span className="biz-tool__icon" aria-hidden>
        <MessageCircle size={22} />
      </span>
      <span className="biz-tool__text">
        <span className="strong">Messages with shops</span>
        <small>
          {chats?.length
            ? [
                unread ? `${unread} unread` : `${chats.length} ${chats.length === 1 ? 'chat' : 'chats'}`,
                meetings ? `${meetings} upcoming ${meetings === 1 ? 'meeting' : 'meetings'}` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : 'Message, call, or meet a shop'}
        </small>
      </span>
      {meetings > 0 && <CalendarDays size={18} aria-hidden className="muted" />}
      <ChevronRight size={18} aria-hidden className="chev" />
    </Link>
  )
}

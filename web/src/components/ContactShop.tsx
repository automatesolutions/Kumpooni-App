// Message, Call, and Meeting buttons for a shop on Kumpooni. The first time, the customer
// agrees that the chat is saved in their repair history (Data Privacy Act of 2012).
import React from 'react'
import {useNavigate} from 'react-router-dom'
import {CalendarDays, Lock, MessageCircle, Phone} from '@/components/icons'
import {businessError} from '@/lib/business'
import {useSession} from '@/state/session'
import {useMyCustomerChatsQuery, useStartCustomerChatMutation} from '@/state/queries/customerChat'
import {toast} from '@/stores/ui'
import {Button, Dialog} from './ui'

type Action = 'message' | 'call' | 'meeting'

const AFTER: Record<Action, string> = {message: '', call: '?call=1', meeting: '?meet=1'}

export function ContactShop({
  orgId,
  shopName,
  messaging,
  size = 'md',
}: {
  orgId: string
  shopName: string
  /** False when the shop can't get messages yet (not verified). */
  messaging: boolean
  size?: 'sm' | 'md'
}) {
  const navigate = useNavigate()
  const {session, isGuest} = useSession()
  const signedIn = !!session && !isGuest
  const {data: chats} = useMyCustomerChatsQuery(signedIn)
  const start = useStartCustomerChatMutation()
  const [asking, setAsking] = React.useState<Action | null>(null)
  const existing = chats?.find(c => c.org_id === orgId)

  if (!messaging) {
    return (
      <p className="small muted row" style={{gap: 'var(--space-1)'}}>
        <Lock size={14} aria-hidden /> This shop can get messages once it's verified.
      </p>
    )
  }

  const go = (action: Action) => {
    if (!signedIn) {
      navigate(`/login?next=${encodeURIComponent(`/shop/${orgId}`)}`)
      return
    }
    if (existing) navigate(`/messages/${existing.id}${AFTER[action]}`)
    else setAsking(action)
  }

  const agree = () => {
    const action = asking ?? 'message'
    start.mutate(
      {orgId, consent: true},
      {
        onSuccess: id => {
          setAsking(null)
          navigate(`/messages/${id}${AFTER[action]}`)
        },
        onError: e => toast(businessError(e, "We couldn't open the chat. Try again."), 'error'),
      },
    )
  }

  return (
    <>
      <div className="contact-shop" role="group" aria-label={`Contact ${shopName}`}>
        <Button size={size === 'sm' ? 'sm' : 'md'} onClick={() => go('message')}>
          <MessageCircle size={18} aria-hidden /> Message
        </Button>
        <Button size={size === 'sm' ? 'sm' : 'md'} variant="secondary" onClick={() => go('call')}>
          <Phone size={18} aria-hidden /> Call
        </Button>
        <Button size={size === 'sm' ? 'sm' : 'md'} variant="secondary" onClick={() => go('meeting')}>
          <CalendarDays size={18} aria-hidden /> Set a meeting
        </Button>
      </div>
      <Dialog open={!!asking} onClose={() => setAsking(null)} title={`Talk to ${shopName}`}>
        <div className="stack" style={{gap: 'var(--space-3)'}}>
          <p>Before your first message, here's how Kumpooni keeps this chat:</p>
          <ul className="stack small" style={{gap: 'var(--space-2)', paddingLeft: 'var(--space-5)'}}>
            <li>
              Your messages, photos, clips, and meetings with {shopName} are saved in your repair history. You and the
              shop's team can read them. The shop's guests can't.
            </li>
            <li>Photos and clips are sealed, so neither side can change them later without it showing.</li>
            <li>
              Calls aren't recorded. If you or the shop turn on Transcribe in a call, that person's words are saved as
              text.
            </li>
            <li>
              Pooni, the Kumpooni assistant, can search this chat to answer your questions about the repair. If you or
              the shop ask Pooni to summarize it, the chat's text goes to Claude AI by Anthropic to write the summary.
            </li>
            <li>The shop sees your name. Share your number only if you want to.</li>
          </ul>
          <p className="small muted">
            We handle this under the Data Privacy Act of 2012. See our <a href="/privacy">privacy notice</a>.
          </p>
          <div className="dlg__foot" style={{marginTop: 0}}>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button onClick={agree} loading={start.isPending}>
              I agree, open the chat
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  )
}

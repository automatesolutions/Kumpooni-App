// Tools in a chat's header: set a meeting (a call at a set time), see upcoming meetings,
// and read the conversation record, which is what Pooni reads (supabase/14-customer-chat.sql).
import React from 'react'
import dayjs from 'dayjs'
import {CalendarDays, Copy, FileText, Headphones, Sparkles, X} from '@/components/icons'
import {businessError} from '@/lib/business'
import {formatDate} from '@/lib/format'
import {toast} from '@/stores/ui'
import {
  meetingOpen,
  SummaryError,
  useCancelMeetingMutation,
  useChatSummaryQuery,
  useConversationRecordQuery,
  useMeetingsQuery,
  useSetMeetingMutation,
  useSummarizeChatMutation,
} from '@/state/queries/customerChat'
import type {ChatMeetingRow, ChatSummaryRow, RecordKind, RecordLine} from '@/types/business'
import {Alert, Button, CardSkeletons, Dialog, ErrorState} from './ui'

const when = (iso: string) => formatDate(iso, 'ddd, D MMM · h:mm A')

/** "Set a meeting" in a chat's header. */
export function MeetingButton({channelId, label}: {channelId: string; label: string}) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label={`Set a meeting in ${label}`}>
        <CalendarDays size={18} aria-hidden /> <span className="huddle-start__text">Meeting</span>
      </Button>
      <SetMeetingDialog open={open} onClose={() => setOpen(false)} channelId={channelId} />
    </>
  )
}

function SetMeetingDialog({open, onClose, channelId}: {open: boolean; onClose: () => void; channelId: string}) {
  const set = useSetMeetingMutation()
  const tomorrow = dayjs().add(1, 'day').hour(10).minute(0)
  const [day, setDay] = React.useState(tomorrow.format('YYYY-MM-DD'))
  const [time, setTime] = React.useState('10:00')
  const [minutes, setMinutes] = React.useState(30)
  const [title, setTitle] = React.useState('')
  const [note, setNote] = React.useState('')
  const [problem, setProblem] = React.useState('')
  const ids = {day: React.useId(), time: React.useId(), len: React.useId(), title: React.useId(), note: React.useId()}

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setProblem('')
    const starts = dayjs(`${day}T${time}`)
    if (!starts.isValid() || starts.isBefore(dayjs().subtract(5, 'minute'))) {
      setProblem('Pick a date and time from now on.')
      return
    }
    set.mutate(
      {channelId, startsAt: starts.toISOString(), minutes, title, note},
      {
        onSuccess: () => {
          toast(`Meeting set for ${when(starts.toISOString())}.`)
          setTitle('')
          setNote('')
          onClose()
        },
      },
    )
  }

  return (
    <Dialog open={open} onClose={onClose} title="Set a meeting">
      <form className="stack" style={{gap: 'var(--space-4)'}} onSubmit={submit}>
        <p className="small muted">
          A call at a set time. Both of you see it here, and a Join button opens 10 minutes before it starts.
        </p>
        <div className="form-row">
          <div className="field">
            <label className="label" htmlFor={ids.day}>
              Date
            </label>
            <input
              id={ids.day}
              className="input"
              type="date"
              required
              min={dayjs().format('YYYY-MM-DD')}
              value={day}
              onChange={e => setDay(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor={ids.time}>
              Time
            </label>
            <input id={ids.time} className="input" type="time" required value={time} onChange={e => setTime(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label className="label" htmlFor={ids.len}>
            How long
          </label>
          <select id={ids.len} className="select" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
            {[15, 30, 45, 60, 90].map(m => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor={ids.title}>
            What it's about <span className="muted">(optional)</span>
          </label>
          <input
            id={ids.title}
            className="input"
            maxLength={120}
            placeholder="Go over the brake quote"
            value={title}
            onChange={e => setTitle(e.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor={ids.note}>
            Note <span className="muted">(optional)</span>
          </label>
          <textarea id={ids.note} className="textarea" rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />
        </div>
        {(problem || set.error) && <Alert>{problem || businessError(set.error, "We couldn't set the meeting. Try again.")}</Alert>}
        <div className="dlg__foot" style={{marginTop: 0}}>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={set.isPending}>
            Set meeting
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

/**
 * Upcoming meetings in a chat, above the messages. When one is about to start, it says so,
 * and the call button in the header joins it.
 */
export function MeetingsBar({channelId}: {channelId: string}) {
  const {data: meetings} = useMeetingsQuery(channelId)
  const cancel = useCancelMeetingMutation()
  const [, tick] = React.useReducer((n: number) => n + 1, 0)
  // Re-check every 30 seconds, so Join appears on time.
  React.useEffect(() => {
    const t = window.setInterval(tick, 30_000)
    return () => window.clearInterval(t)
  }, [])
  if (!meetings?.length) return null
  return (
    <ul className="meetings" aria-label="Meetings">
      {meetings.slice(0, 3).map(m => (
        <MeetingRow
          key={m.id}
          meeting={m}
          onCancel={() =>
            cancel.mutate(m, {
              onSuccess: () => toast('Meeting canceled.'),
              onError: e => toast(businessError(e), 'error'),
            })
          }
        />
      ))}
    </ul>
  )
}

function MeetingRow({meeting, onCancel}: {meeting: ChatMeetingRow; onCancel: () => void}) {
  const now = meetingOpen(meeting)
  return (
    <li className={`meeting${now ? ' meeting--now' : ''}`}>
      {now ? <Headphones size={18} aria-hidden /> : <CalendarDays size={18} aria-hidden />}
      <span className="meeting__text">
        <span className="strong">{now ? 'Meeting now' : when(meeting.starts_at)}</span>
        <small>
          {meeting.minutes} minutes{meeting.title ? ` · ${meeting.title}` : ''}
          {now ? ' · Use the Call button above to join.' : ''}
        </small>
        {meeting.note && <small>{meeting.note}</small>}
      </span>
      <button type="button" className="icon-btn" aria-label={`Cancel the meeting on ${when(meeting.starts_at)}`} onClick={onCancel}>
        <X size={18} />
      </button>
    </li>
  )
}

const KIND_LABEL: Record<RecordKind, string> = {
  message: 'Message',
  photo: 'Photo',
  clip: 'Video clip',
  clip_said: 'Said in a clip',
  call: 'Said in a call',
  meeting: 'Meeting',
}

/** "Record" in a chat's header: everything said, as text, the way Pooni reads it. */
export function RecordButton({channelId, label}: {channelId: string; label: string}) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label={`See the record of ${label}`}>
        <FileText size={18} aria-hidden /> <span className="huddle-start__text">Record</span>
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Record of ${label}`} wide>
        {open && <RecordBody channelId={channelId} label={label} />}
      </Dialog>
    </>
  )
}

function RecordBody({channelId, label}: {channelId: string; label: string}) {
  const {data: lines, isLoading, error, refetch} = useConversationRecordQuery(channelId, true)
  const text = (lines ?? [])
    .filter(l => l.text.trim() || l.kind === 'photo' || l.kind === 'clip')
    .map(
      l =>
        `[${formatDate(l.at, 'D MMM YYYY h:mm A')}] ${l.speaker_name ?? 'Someone'} (${KIND_LABEL[l.kind]}): ${
          l.text.trim() || (l.kind === 'photo' ? 'sent a photo' : 'sent a clip')
        }`,
    )
    .join('\n')

  if (isLoading) return <CardSkeletons count={3} height={40} />
  if (error) return <ErrorState error={error} onRetry={refetch} />
  return (
    <div className="stack" style={{gap: 'var(--space-3)'}}>
      <p className="small muted">
        Messages, what was said in calls and clips, and meetings, oldest first. Pooni reads this to answer questions
        about the repair. Only you and the other side of this chat can see it.
      </p>
      {!lines?.length ? (
        <p>Nothing here yet. Send a message, or turn on Transcribe in a call.</p>
      ) : (
        <>
          <PooniSummary channelId={channelId} lines={lines} />
          <ol className="record">
            {lines.map((l, i) => (
              <li key={`${l.ref}-${i}`} className={`record__line record__line--${l.kind}`}>
                <span className="record__meta">
                  {formatDate(l.at, 'D MMM, h:mm A')} · {l.speaker_name ?? 'Someone'} · {KIND_LABEL[l.kind]}
                </span>
                <span>{l.text.trim() || (l.kind === 'photo' ? 'Sent a photo.' : l.kind === 'clip' ? 'Sent a clip.' : '')}</span>
              </li>
            ))}
          </ol>
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void navigator.clipboard
                  .writeText(`Conversation with ${label}\n\n${text}`)
                  .then(() => toast('Copied the record.'))
                  .catch(() => toast("We couldn't copy it. Select the text instead.", 'error'))
              }>
              <Copy size={16} aria-hidden /> Copy the record
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

const SUMMARY_PROBLEM: Record<SummaryError['problem'], string> = {
  not_configured: "Pooni summaries aren't turned on yet. You can still read and copy the record below.",
  person_limit: "You've made today's 10 summaries. Try again tomorrow.",
  app_limit: 'Pooni has made all the summaries it can today. Try again tomorrow.',
  invented_fact: "Pooni's summary had a price that isn't in the chat, so we didn't show it. Try again.",
  empty: 'There is nothing to summarize yet.',
  failed: "Pooni couldn't summarize this chat. Try again.",
}

/** Pooni's summary of the chat, by Claude Haiku 5.5. Saved, so it's made again only after new lines. */
function PooniSummary({channelId, lines}: {channelId: string; lines: RecordLine[]}) {
  const {data: saved, isLoading} = useChatSummaryQuery(channelId, true)
  const summarize = useSummarizeChatMutation(channelId)
  const problem = summarize.error instanceof SummaryError ? summarize.error.problem : summarize.error ? 'failed' : null
  const lastAt = lines.length ? lines[lines.length - 1].at : null
  const outdated = !!saved && !!lastAt && new Date(lastAt) > new Date(saved.up_to)

  return (
    <section className="pooni-summary" aria-label="Pooni's summary">
      <div className="row row--between" style={{gap: 'var(--space-2)', flexWrap: 'wrap'}}>
        <h3 className="row" style={{gap: 'var(--space-1)', fontSize: 'var(--text-md)'}}>
          <Sparkles size={18} aria-hidden /> Pooni's summary
        </h3>
        {(!saved || outdated) && (
          <Button size="sm" onClick={() => summarize.mutate()} loading={summarize.isPending} disabled={isLoading}>
            {saved ? 'Update the summary' : 'Summarize this chat'}
          </Button>
        )}
      </div>
      {problem &&
        (problem === 'not_configured' || problem === 'empty' ? (
          <p className="small muted">{SUMMARY_PROBLEM[problem]}</p>
        ) : (
          <Alert>{SUMMARY_PROBLEM[problem]}</Alert>
        ))}
      {saved ? (
        <SummaryBody row={saved} outdated={outdated} />
      ) : (
        !problem && (
          <p className="small muted">
            Pooni reads this record and writes what was agreed, the prices, and what happens next. Check it against the
            record before you rely on it.
          </p>
        )
      )}
    </section>
  )
}

function SummaryBody({row, outdated}: {row: ChatSummaryRow; outdated: boolean}) {
  const parts: [string, string[]][] = [
    ['Agreed', row.agreed],
    ['Prices', row.prices],
    ['Next steps', row.next_steps],
    ['Not answered yet', row.open_questions],
  ]
  return (
    <div className="stack" style={{gap: 'var(--space-2)'}}>
      <p>{row.summary}</p>
      {parts
        .filter(([, items]) => items.length)
        .map(([title, items]) => (
          <div key={title}>
            <p className="small strong">{title}</p>
            <ul className="pooni-summary__list small">
              {items.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          </div>
        ))}
      <p className="xsmall muted">
        {outdated ? 'New messages since this summary. ' : ''}Written by Pooni with Claude AI on{' '}
        {formatDate(row.created_at, 'D MMM YYYY, h:mm A')}, from {row.lines} {row.lines === 1 ? 'line' : 'lines'}. It
        can make mistakes, so check the record.
      </p>
    </div>
  )
}

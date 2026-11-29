// Customers talk to shops (supabase/14-customer-chat.sql): the shop's public page, the
// customer's inbox, meetings, transcripts, and the conversation record Pooni reads.
import React from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {supabase} from '@/lib/supabase'
import type {ChatMeetingRow, ChatSummaryRow, ChatTranscriptRow, CustomerChat, RecordLine, ShopOnKumpooni} from '@/types/business'

const keys = {
  shop: (orgId: string) => ['public-shop', orgId] as const,
  onKumpooni: (ids: string[]) => ['shops-on-kumpooni', ids] as const,
  inbox: ['customer-chats'] as const,
  meetings: (channelId: string) => ['chat', 'meetings', channelId] as const,
  orgMeetings: (orgId: string) => ['chat', 'org-meetings', orgId] as const,
  transcripts: (channelId: string) => ['chat', 'transcripts', channelId] as const,
  record: (channelId: string) => ['chat', 'record', channelId] as const,
  summary: (channelId: string) => ['chat', 'summary', channelId] as const,
}

/** A shop's public page. Anyone can see it, signed in or not. */
export function usePublicShopQuery(orgId: string | undefined) {
  return useQuery({
    queryKey: keys.shop(orgId ?? ''),
    enabled: !!orgId,
    queryFn: async () => {
      const {data, error} = await supabase.rpc('public_shop', {p_org: orgId!})
      if (error) throw error
      return data?.[0] ?? null
    },
  })
}

/** Which of these Google places are shops on Kumpooni, by place id. */
export function useShopsOnKumpooniQuery(placeIds: string[]) {
  const ids = [...new Set(placeIds)].sort().slice(0, 60)
  return useQuery({
    queryKey: keys.onKumpooni(ids),
    enabled: ids.length > 0,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const {data, error} = await supabase.rpc('shops_on_kumpooni', {p_place_ids: ids})
      if (error) throw error
      const map: Record<string, ShopOnKumpooni> = {}
      for (const row of data ?? []) map[row.place_id] = row
      return map
    },
  })
}

/** The signed-in person's chats with shops. */
export function useMyCustomerChatsQuery(enabled = true) {
  return useQuery({
    queryKey: keys.inbox,
    enabled,
    refetchInterval: 30_000,
    queryFn: async (): Promise<CustomerChat[]> => {
      const {data, error} = await supabase.rpc('my_customer_chats')
      if (error) throw error
      return (data ?? []).map(c => ({...c, unread: Number(c.unread)}))
    },
  })
}

/** Opens (or makes) the chat with a shop. consent must be true the first time. */
export function useStartCustomerChatMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({orgId, consent}: {orgId: string; consent: boolean}) => {
      const {data, error} = await supabase.rpc('start_customer_chat', {p_org: orgId, p_consent: consent})
      if (error) throw error
      return data as string
    },
    onSuccess: () => void qc.invalidateQueries({queryKey: keys.inbox}),
  })
}

// ---------- Meetings ----------

/** Meetings in one chat that haven't ended, soonest first. Updates live. */
export function useMeetingsQuery(channelId: string) {
  const qc = useQueryClient()
  const topic = React.useId()
  React.useEffect(() => {
    if (!channelId) return
    const channel = supabase
      .channel(`chat-meetings:${channelId}:${topic}`)
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'chat_meetings', filter: `channel_id=eq.${channelId}`},
        () => void qc.invalidateQueries({queryKey: keys.meetings(channelId)}),
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(channel)
    }
  }, [channelId, qc, topic])

  return useQuery({
    queryKey: keys.meetings(channelId),
    enabled: !!channelId,
    refetchInterval: 60_000,
    queryFn: async (): Promise<ChatMeetingRow[]> => {
      const since = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString()
      const {data, error} = await supabase
        .from('chat_meetings')
        .select('*')
        .eq('channel_id', channelId)
        .is('canceled_at', null)
        .gte('starts_at', since)
        .order('starts_at')
        .limit(20)
      if (error) throw error
      return (data ?? []).filter(m => meetingEnd(m) > Date.now())
    },
  })
}

/** Meetings in the next 7 days, across every chat the caller can read in one shop. */
export function useShopMeetingsQuery(orgId: string) {
  return useQuery({
    queryKey: keys.orgMeetings(orgId),
    enabled: !!orgId,
    refetchInterval: 60_000,
    queryFn: async (): Promise<ChatMeetingRow[]> => {
      const now = Date.now()
      const {data, error} = await supabase
        .from('chat_meetings')
        .select('*')
        .eq('org_id', orgId)
        .is('canceled_at', null)
        .gte('starts_at', new Date(now - 4 * 60 * 60 * 1000).toISOString())
        .lte('starts_at', new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString())
        .order('starts_at')
        .limit(10)
      if (error) throw error
      return (data ?? []).filter(m => meetingEnd(m) > now)
    },
  })
}

export const meetingEnd = (m: Pick<ChatMeetingRow, 'starts_at' | 'minutes'>) =>
  new Date(m.starts_at).getTime() + m.minutes * 60_000

/** Join opens 10 minutes before a meeting starts and stays open until it ends. */
export const meetingOpen = (m: Pick<ChatMeetingRow, 'starts_at' | 'minutes'>, now = Date.now()) =>
  now >= new Date(m.starts_at).getTime() - 10 * 60_000 && now < meetingEnd(m)

type MeetingInput = {channelId: string; startsAt: string; minutes: number; title: string; note: string}

export function useSetMeetingMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({channelId, startsAt, minutes, title, note}: MeetingInput) => {
      const {data, error} = await supabase
        .from('chat_meetings')
        .insert({
          channel_id: channelId,
          starts_at: startsAt,
          minutes,
          title: title.trim() || null,
          note: note.trim() || null,
        })
        .select('*')
        .single()
      if (error) throw error
      return data
    },
    onSuccess: row => {
      void qc.invalidateQueries({queryKey: keys.meetings(row.channel_id)})
      void qc.invalidateQueries({queryKey: keys.orgMeetings(row.org_id)})
      void qc.invalidateQueries({queryKey: keys.inbox})
    },
  })
}

export function useCancelMeetingMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (meeting: ChatMeetingRow) => {
      const {error} = await supabase
        .from('chat_meetings')
        .update({canceled_at: new Date().toISOString()})
        .eq('id', meeting.id)
      if (error) throw error
      return meeting
    },
    onSuccess: row => {
      void qc.invalidateQueries({queryKey: keys.meetings(row.channel_id)})
      void qc.invalidateQueries({queryKey: keys.orgMeetings(row.org_id)})
      void qc.invalidateQueries({queryKey: keys.inbox})
    },
  })
}

// ---------- Transcripts and the record ----------

/** Clip transcripts in one chat, by message id. */
export function useClipTranscriptsQuery(channelId: string, enabled = true) {
  return useQuery({
    queryKey: keys.transcripts(channelId),
    enabled: !!channelId && enabled,
    queryFn: async () => {
      const {data, error} = await supabase
        .from('chat_transcripts')
        .select('*')
        .eq('channel_id', channelId)
        .eq('source', 'clip')
        .limit(500)
      if (error) throw error
      const map: Record<string, ChatTranscriptRow> = {}
      for (const row of data ?? []) if (row.message_id) map[row.message_id] = row
      return map
    },
  })
}

/** Saves what was said in a clip. A failure never stops the clip from sending. */
export async function saveClipTranscript(channelId: string, messageId: string, text: string, lang: string) {
  const clean = text.trim().slice(0, 4000)
  if (!clean) return
  const {error} = await supabase
    .from('chat_transcripts')
    .insert({channel_id: channelId, source: 'clip', message_id: messageId, text: clean, lang})
  if (error) console.warn('Could not save the clip transcript', error)
}

/** Everything said in one chat, as text, oldest first. */
export function useConversationRecordQuery(channelId: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.record(channelId),
    enabled: !!channelId && enabled,
    queryFn: async (): Promise<RecordLine[]> => {
      const {data, error} = await supabase.rpc('conversation_record', {p_channel: channelId})
      if (error) throw error
      return data ?? []
    },
  })
}

// ---------- Pooni summaries (supabase/15-chat-summaries.sql, functions/summarize-chat) ----------

/** The newest Pooni summary of a chat, or null. */
export function useChatSummaryQuery(channelId: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.summary(channelId),
    enabled: !!channelId && enabled,
    queryFn: async (): Promise<ChatSummaryRow | null> => {
      const {data, error} = await supabase
        .from('chat_summaries')
        .select('*')
        .eq('channel_id', channelId)
        .order('created_at', {ascending: false})
        .limit(1)
        .maybeSingle()
      if (error) throw error
      return data
    },
  })
}

/** Why a summary couldn't be made. */
export type SummaryProblem = 'not_configured' | 'person_limit' | 'app_limit' | 'invented_fact' | 'empty' | 'failed'

export class SummaryError extends Error {
  constructor(public problem: SummaryProblem) {
    super(problem)
  }
}

/** Asks Pooni (Claude Haiku 5.5, in the summarize-chat edge function) to summarize a chat. */
export function useSummarizeChatMutation(channelId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (): Promise<ChatSummaryRow> => {
      const {data, error} = await supabase.functions.invoke('summarize-chat', {body: {channel_id: channelId}})
      if (error) {
        let problem: SummaryProblem = 'failed'
        const res = (error as {context?: Response}).context
        if (res && typeof res.json === 'function') {
          if (res.status === 404 || res.status === 503) problem = 'not_configured'
          const body = await res.json().catch(() => null)
          if (body?.error && ['not_configured', 'person_limit', 'app_limit', 'invented_fact'].includes(body.error))
            problem = body.error
        }
        throw new SummaryError(problem)
      }
      if (data?.empty) throw new SummaryError('empty')
      if (!data?.summary) throw new SummaryError('failed')
      return data.summary as ChatSummaryRow
    },
    onSuccess: row => qc.setQueryData(keys.summary(channelId), row),
  })
}

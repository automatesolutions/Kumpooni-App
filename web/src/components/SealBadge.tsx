// Shows whether a photo, clip, or document is sealed (src/lib/seal.ts), and opens the
// details: when it was sealed, how it was made, its fingerprint, and what the checks found.
import React from 'react'
import {useQuery} from '@tanstack/react-query'
import {AlertTriangle, Camera, ShieldCheck, Upload} from '@/components/icons'
import {Button, Dialog} from '@/components/ui'
import {fetchSeal, matchesSeal, sourceLabel, type Seal, type SealBucket} from '@/lib/seal'

type Match = 'checking' | 'same' | 'changed' | 'unchecked' | 'error'

function useSeal(bucket: SealBucket, path: string) {
  return useQuery({
    queryKey: ['seal', bucket, path],
    queryFn: () => fetchSeal(bucket, path),
    staleTime: Infinity,
    retry: 1,
  })
}

function useMatch(seal: Seal | null | undefined, url: string | null | undefined, auto: boolean, bucket: string, path: string) {
  const [asked, setAsked] = React.useState(false)
  const run = !!seal && !!url && (auto || asked)
  const q = useQuery({
    queryKey: ['seal-match', bucket, path, url],
    queryFn: () => matchesSeal(url!, seal!),
    enabled: run,
    staleTime: Infinity,
    retry: 1,
  })
  const state: Match = !run ? 'unchecked' : q.isPending ? 'checking' : q.isError ? 'error' : q.data ? 'same' : 'changed'
  return {state, check: () => (asked ? q.refetch() : setAsked(true))}
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-PH', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila'})

/**
 * A small badge under a photo, clip, or document.
 * - url: a link to the file, so the badge can check its fingerprint.
 * - auto: check right away (photos). Clips wait until someone taps Check, to save data.
 */
export function SealBadge({
  bucket,
  path,
  url,
  auto = true,
}: {
  bucket: SealBucket
  path: string
  url?: string | null
  auto?: boolean
}) {
  const seal = useSeal(bucket, path)
  const match = useMatch(seal.data, url, auto, bucket, path)
  const [open, setOpen] = React.useState(false)

  if (seal.isPending) return null
  const s = seal.data
  const warn = !!s && s.source === 'upload' && (s.checks.ai || !!s.checks.edited_with)

  let tone = 'muted'
  let icon = <ShieldCheck size={14} aria-hidden />
  let text = 'Not sealed'
  if (seal.isError) {
    text = "Couldn't read the seal"
  } else if (s && match.state === 'changed') {
    tone = 'bad'
    icon = <AlertTriangle size={14} aria-hidden />
    text = 'Changed after it was saved'
  } else if (s && s.checks.ai) {
    tone = 'bad'
    icon = <AlertTriangle size={14} aria-hidden />
    text = 'AI label found'
  } else if (s && s.source === 'camera') {
    tone = match.state === 'same' ? 'good' : 'muted'
    icon = <Camera size={14} aria-hidden />
    text = match.state === 'checking' ? 'Checking the seal' : 'Recorded in Kumpooni'
  } else if (s) {
    tone = warn ? 'warn' : 'muted'
    icon = warn ? <AlertTriangle size={14} aria-hidden /> : <Upload size={14} aria-hidden />
    text = s.checks.edited_with ? `Edited in ${s.checks.edited_with}` : 'Uploaded'
  }

  return (
    <>
      <button
        type="button"
        className={`seal seal--${tone}`}
        onClick={e => {
          e.preventDefault()
          e.stopPropagation()
          setOpen(true)
        }}
        aria-label={`${text}. See the seal details.`}>
        {icon}
        <span>{text}</span>
        {s && match.state === 'same' && <ShieldCheck size={14} aria-hidden className="seal__ok" />}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Seal details">
        <SealDetails seal={s ?? null} match={match.state} onCheck={url ? match.check : undefined} />
      </Dialog>
    </>
  )
}

function SealDetails({seal, match, onCheck}: {seal: Seal | null; match: Match; onCheck?: () => void}) {
  if (!seal) {
    return (
      <div className="stack" style={{gap: 'var(--space-3)'}}>
        <p>This file has no seal. It was added before Kumpooni sealed files, or the seal didn't save.</p>
        <p className="small muted">Without a seal, nobody can show the file wasn't changed later.</p>
      </div>
    )
  }
  const c = seal.checks
  return (
    <div className="stack" style={{gap: 'var(--space-4)'}}>
      <MatchLine match={match} />
      <dl className="seal-dl">
        <dt>Sealed</dt>
        <dd>{when(seal.sealed_at)} (Kumpooni's clock, not the phone's)</dd>
        <dt>How</dt>
        <dd>{sourceLabel(seal.source)}</dd>
        {seal.located && (
          <>
            <dt>Where</dt>
            <dd>
              {seal.mine && seal.lat != null && seal.lng != null ? (
                <a
                  href={`https://www.google.com/maps?q=${seal.lat.toFixed(5)},${seal.lng.toFixed(5)}`}
                  target="_blank"
                  rel="noreferrer">
                  See it on the map
                </a>
              ) : (
                'Saved. Only the person who took it can see it.'
              )}
            </dd>
          </>
        )}
        <dt>Fingerprint</dt>
        <dd>
          <code title={seal.sha256}>{seal.sha256.slice(0, 16)}</code>
        </dd>
      </dl>

      {seal.source === 'upload' && (
        <section className="stack" style={{gap: 'var(--space-2)'}}>
          <h3 className="biz-section-title">What we found inside the file</h3>
          <ul className="seal-checks">
            {c.ai && <li className="seal-checks__bad">AI label found, from {c.ai_by ?? 'the file'}.</li>}
            {c.edited_with && <li className="seal-checks__warn">Edited in {c.edited_with}.</li>}
            {c.credentials && !c.ai && <li>It has Content Credentials, with no AI label.</li>}
            {c.camera && <li>Camera: {c.camera}.</li>}
            {c.taken && <li>The camera's date: {c.taken}. A phone's clock can be changed.</li>}
            {!c.ai && !c.edited_with && !c.credentials && !c.camera && <li>No labels or camera details.</li>}
          </ul>
          <p className="small muted">
            These are hints. A file can be edited or made by AI without leaving a label, so only photos taken with
            Kumpooni's camera get "Recorded in Kumpooni".
          </p>
        </section>
      )}

      {onCheck && match !== 'checking' && (
        <Button variant="secondary" onClick={onCheck}>
          <ShieldCheck size={18} aria-hidden /> {match === 'unchecked' ? 'Check the fingerprint' : 'Check again'}
        </Button>
      )}
    </div>
  )
}

function MatchLine({match}: {match: Match}) {
  if (match === 'same')
    return (
      <p className="seal-line seal-line--good">
        <ShieldCheck size={18} aria-hidden /> Not changed since it was sealed.
      </p>
    )
  if (match === 'changed')
    return (
      <p className="seal-line seal-line--bad">
        <AlertTriangle size={18} aria-hidden /> This file was changed after it was sealed. Don't rely on it as proof.
      </p>
    )
  if (match === 'checking') return <p className="seal-line">Checking the fingerprint.</p>
  if (match === 'error') return <p className="seal-line">We couldn't open the file to check it. Try again.</p>
  return <p className="seal-line">Tap Check to compare the file with its seal.</p>
}

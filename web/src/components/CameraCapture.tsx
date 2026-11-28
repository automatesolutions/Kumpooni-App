// Kumpooni's own camera screen. Photos taken here are sealed as "Taken with Kumpooni's
// camera" (src/lib/seal.ts). When a screen allows it, people can choose a file instead,
// and that file is sealed as an upload after inspectFile() looks inside it.
import React from 'react'
import {Camera, MapPin, Refresh, Trash2, Upload} from '@/components/icons'
import {Button, Dialog} from '@/components/ui'
import {
  currentPlace,
  inspectFile,
  sealLocationOn,
  setSealLocation,
  type FileChecks,
  type Place,
  type SealSource,
} from '@/lib/seal'

export type Captured = {file: File; source: SealSource; checks: FileChecks}

const MAX_SIDE = 2000

export const canUseCamera = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/** One frame of the live video as a JPEG, at most 2000px on the long side. */
async function grabFrame(video: HTMLVideoElement): Promise<File | null> {
  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) return null
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.88))
  return blob ? new File([blob], `photo-${Date.now()}.jpg`, {type: 'image/jpeg'}) : null
}

export function CameraDialog({
  open,
  onClose,
  onDone,
  title = 'Take a photo',
  multiple = false,
  upload,
  busy,
}: {
  open: boolean
  onClose: () => void
  /** Called with the photos (or chosen files) and, if it's on, where they were taken. */
  onDone: (items: Captured[], place: Place | null) => void
  title?: string
  multiple?: boolean
  /** Lets people choose a file instead. Leave it out for camera-only proof. */
  upload?: {accept: string; label?: string}
  busy?: boolean
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      {open && <CameraBody onDone={onDone} multiple={multiple} upload={upload} busy={busy} />}
    </Dialog>
  )
}

function CameraBody({
  onDone,
  multiple,
  upload,
  busy,
}: {
  onDone: (items: Captured[], place: Place | null) => void
  multiple: boolean
  upload?: {accept: string; label?: string}
  busy?: boolean
}) {
  const video = React.useRef<HTMLVideoElement>(null)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const [facing, setFacing] = React.useState<'environment' | 'user'>('environment')
  const [state, setState] = React.useState<'starting' | 'live' | 'blocked' | 'none'>(
    canUseCamera() ? 'starting' : 'none',
  )
  const [shots, setShots] = React.useState<{file: File; url: string}[]>([])
  const [located, setLocated] = React.useState(sealLocationOn)
  const [working, setWorking] = React.useState(false)
  const [flash, setFlash] = React.useState(false)

  React.useEffect(() => {
    if (!canUseCamera()) return
    let stream: MediaStream | null = null
    let cancelled = false
    setState('starting')
    navigator.mediaDevices
      .getUserMedia({video: {facingMode: {ideal: facing}, width: {ideal: 1920}, height: {ideal: 1080}}, audio: false})
      .then(s => {
        if (cancelled) return s.getTracks().forEach(t => t.stop())
        stream = s
        if (video.current) {
          video.current.srcObject = s
          void video.current.play().catch(() => undefined)
        }
        setState('live')
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setState(e instanceof DOMException && e.name === 'NotFoundError' ? 'none' : 'blocked')
      })
    return () => {
      cancelled = true
      stream?.getTracks().forEach(t => t.stop())
    }
  }, [facing])

  // Free the thumbnails when the dialog closes.
  const shotsRef = React.useRef(shots)
  shotsRef.current = shots
  React.useEffect(() => () => shotsRef.current.forEach(s => URL.revokeObjectURL(s.url)), [])

  const place = async () => (located ? currentPlace() : null)

  const take = async () => {
    if (!video.current) return
    const file = await grabFrame(video.current)
    if (!file) return
    setFlash(true)
    window.setTimeout(() => setFlash(false), 150)
    const shot = {file, url: URL.createObjectURL(file)}
    if (multiple) setShots(s => [...s, shot])
    else setShots([shot])
  }

  const finish = async () => {
    setWorking(true)
    try {
      onDone(
        shots.map(s => ({file: s.file, source: 'camera' as const, checks: {}})),
        await place(),
      )
    } finally {
      setWorking(false)
    }
  }

  const chooseFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (!files.length) return
    setWorking(true)
    try {
      const items = await Promise.all(
        files.map(async file => ({file, source: 'upload' as const, checks: await inspectFile(file)})),
      )
      onDone(items, await place())
    } finally {
      setWorking(false)
    }
  }

  const single = !multiple && shots.length === 1

  return (
    <div className="stack" style={{gap: 'var(--space-3)'}}>
      <div className={`cam${flash ? ' cam--flash' : ''}`}>
        <video ref={video} className="cam__view" playsInline muted aria-label="Camera" hidden={single} />
        {single && <img src={shots[0].url} alt="The photo you took" className="cam__view" />}
        {state === 'starting' && !single && <p className="cam__note">Opening the camera</p>}
        {state === 'blocked' && (
          <p className="cam__note">
            Kumpooni can't use the camera. Allow the camera for this site in your browser settings, then try again.
          </p>
        )}
        {state === 'none' && (
          <p className="cam__note">
            No camera found. Open Kumpooni on your phone to take proof photos
            {upload ? ', or choose a file below.' : '.'}
          </p>
        )}
        {state === 'live' && !single && (
          <button
            type="button"
            className="icon-btn cam__flip"
            onClick={() => setFacing(f => (f === 'environment' ? 'user' : 'environment'))}
            aria-label="Switch camera">
            <Refresh size={20} />
          </button>
        )}
      </div>

      {multiple && shots.length > 0 && (
        <ul className="cam__shots" aria-label="Photos taken">
          {shots.map((s, i) => (
            <li key={s.url}>
              <img src={s.url} alt={`Photo ${i + 1}`} />
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => {
                  URL.revokeObjectURL(s.url)
                  setShots(all => all.filter(x => x !== s))
                }}>
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <label className="cam__loc">
        <input
          type="checkbox"
          checked={located}
          onChange={e => {
            setLocated(e.target.checked)
            setSealLocation(e.target.checked)
          }}
        />
        <MapPin size={18} aria-hidden />
        <span>
          Save where it was taken
          <small>Only you can see the location.</small>
        </span>
      </label>

      <div className="row" style={{flexWrap: 'wrap', justifyContent: 'flex-end'}}>
        {single ? (
          <>
            <Button
              variant="secondary"
              onClick={() => {
                URL.revokeObjectURL(shots[0].url)
                setShots([])
              }}>
              Retake
            </Button>
            <Button onClick={finish} loading={working || busy}>
              Use this photo
            </Button>
          </>
        ) : (
          <>
            {multiple && shots.length > 0 && (
              <Button variant="secondary" onClick={finish} loading={working || busy}>
                {shots.length === 1 ? 'Use 1 photo' : `Use ${shots.length} photos`}
              </Button>
            )}
            <Button onClick={take} disabled={state !== 'live'}>
              <Camera size={18} aria-hidden /> Take photo
            </Button>
          </>
        )}
      </div>

      {upload && (
        <div className="cam__alt">
          <input
            ref={fileInput}
            type="file"
            accept={upload.accept}
            multiple={multiple}
            className="visually-hidden"
            tabIndex={-1}
            onChange={e => {
              void chooseFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <Button variant="ghost" size="sm" onClick={() => fileInput.current?.click()} disabled={working || busy}>
            <Upload size={16} aria-hidden /> {upload.label ?? 'Choose a file instead'}
          </Button>
          <small>Files you choose are marked "Uploaded" and checked for AI and editing labels.</small>
        </div>
      )}
      {!upload && (
        <p className="small muted">
          Proof photos must be taken here, so they're sealed with the time they were taken.
        </p>
      )}
    </div>
  )
}

import React from 'react'
import {Link} from 'react-router-dom'
import {Camera, Wrench} from '@/components/icons'
import {Button} from '@/components/ui'
import {CameraDialog, type Captured} from '@/components/CameraCapture'
import type {Place} from '@/lib/seal'
import type {NextStep} from '@/lib/next-step'

/**
 * The one primary action for a repair, with a short mechanic-friend line under it.
 * Pass `to` for a link, `onAction` for a button, or `onPhoto` to open the camera.
 */
export function Coach({
  step,
  to,
  onAction,
  onPhoto,
  busy,
  tone = 'card',
  title,
}: {
  step: NextStep
  to?: string
  onAction?: () => void
  onPhoto?: (shot: Captured, place: Place | null) => void
  busy?: boolean
  tone?: 'card' | 'hero'
  title?: React.ReactNode
}) {
  const id = React.useId()
  return (
    <section className={`coach coach--${tone}`} aria-labelledby={id}>
      <p id={id} className="coach__eyebrow">
        Next step
      </p>
      {title && <p className="coach__title">{title}</p>}
      {onPhoto ? (
        <PhotoButton onPick={onPhoto} busy={busy}>
          {step.label}
        </PhotoButton>
      ) : to ? (
        <Link to={to} className="btn btn--primary btn--lg">
          {step.label}
        </Link>
      ) : (
        <Button size="lg" onClick={onAction} loading={busy}>
          {step.label}
        </Button>
      )}
      <p className="coach__line">
        <Wrench size={16} aria-hidden /> {step.line}
      </p>
    </section>
  )
}

/**
 * Opens Kumpooni's camera, so the photo is sealed as "Recorded in Kumpooni".
 * "Choose a file instead" picks a PDF or a photo from the phone, which is marked "Uploaded".
 */
export function PhotoButton({
  onPick,
  busy,
  children,
  variant = 'primary',
  size = 'lg',
  title = 'Take a photo of the quote',
}: {
  onPick: (shot: Captured, place: Place | null) => void
  busy?: boolean
  children: React.ReactNode
  variant?: 'primary' | 'secondary'
  size?: 'md' | 'lg'
  title?: string
}) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <Button variant={variant} size={size} loading={busy} onClick={() => setOpen(true)}>
        <Camera size={20} aria-hidden /> {children}
      </Button>
      <CameraDialog
        open={open}
        onClose={() => setOpen(false)}
        title={title}
        busy={busy}
        upload={{accept: 'image/jpeg,image/png,image/webp,application/pdf', label: 'Choose a file instead'}}
        onDone={([shot], place) => {
          setOpen(false)
          if (shot) onPick(shot, place)
        }}
      />
    </>
  )
}

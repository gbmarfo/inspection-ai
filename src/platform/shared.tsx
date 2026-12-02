import { useEffect, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { STATUS_LABELS, type ItemStatus } from './types'

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="ap-modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className={`ap-modal${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="ap-modal-header">
          <h2>{title}</h2>
          <button type="button" className="ap-icon-btn" onClick={onClose} aria-label="Close dialog">
            <X size={16} />
          </button>
        </header>
        <div className="ap-modal-body">{children}</div>
      </div>
    </div>
  )
}

export function StatusPill({ status }: { status: ItemStatus }) {
  return <span className={`ap-status ap-status-${status}`}>{STATUS_LABELS[status]}</span>
}

export function ProgressBar({ value }: { value: number }) {
  return (
    <div className="ap-progress" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  )
}

export function LabelDot({ color }: { color: string }) {
  return <span className="ap-dot" style={{ backgroundColor: color }} />
}

export function Notice({
  tone = 'info',
  children,
  onDismiss,
}: {
  tone?: 'info' | 'error' | 'success'
  children: ReactNode
  onDismiss?: () => void
}) {
  return (
    <div className={`ap-notice ap-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <span>{children}</span>
      {onDismiss && (
        <button type="button" className="ap-icon-btn" onClick={onDismiss} aria-label="Dismiss message">
          <X size={14} />
        </button>
      )}
    </div>
  )
}

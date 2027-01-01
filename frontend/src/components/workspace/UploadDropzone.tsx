import { useCallback, useRef, useState } from 'react'
import { UPLOAD_RULES, validateReportFile, type UploadRejection } from '../../lib/reportContract'

type UploadDropzoneProps = {
  onFile: (file: File) => void
  disabled?: boolean
  /** an error raised by the intake or the processing service */
  error?: UploadRejection | null
  fileName?: string
}

/**
 * The PDF intake.
 *
 * Drag-and-drop is implemented from the platform's own events, so it needs no
 * dependency. The control is a real `<input type="file">` underneath a styled
 * surface: clicking, tabbing and screen readers all behave natively, and the
 * drop target is a visual affordance on top of that rather than a replacement
 * for it.
 */
export function UploadDropzone({ onFile, disabled = false, error, fileName }: UploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [localError, setLocalError] = useState<UploadRejection | null>(null)

  const shown = error ?? localError

  const accept = useCallback(
    (candidate: File | undefined) => {
      if (!candidate) return
      const rejection = validateReportFile(candidate)
      if (rejection) {
        setLocalError(rejection)
        return
      }
      setLocalError(null)
      onFile(candidate)
    },
    [onFile],
  )

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    if (disabled) return
    const file = event.dataTransfer.files?.[0]
    if (event.dataTransfer.files && event.dataTransfer.files.length > 1) {
      setLocalError({
        kind: 'type',
        message: 'One report at a time, please. Choose a single PDF.',
      })
      return
    }
    accept(file)
  }

  return (
    <div className="vyra-upload">
      <div
        className={`vyra-upload__dropzone${dragging ? ' is-dragging' : ''}${
          disabled ? ' is-disabled' : ''
        }${shown ? ' has-error' : ''}`}
        onDragOver={(event) => {
          event.preventDefault()
          if (!disabled) setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => {
          if (!disabled) inputRef.current?.click()
        }}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        aria-describedby="vyra-upload-hint"
        onKeyDown={(event) => {
          if (disabled) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            inputRef.current?.click()
          }
        }}
      >
        <svg className="vyra-upload__icon" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path
            d="M16 21V6m0 0-5.5 5.5M16 6l5.5 5.5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5 20v3.2A2.8 2.8 0 0 0 7.8 26h16.4a2.8 2.8 0 0 0 2.8-2.8V20"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>

        <div className="vyra-upload__text">
          <p className="vyra-upload__title">
            {dragging ? 'Release to add the report' : 'Drop a report here, or choose a file'}
          </p>
          <p className="vyra-upload__hint" id="vyra-upload-hint">
            PDF only · up to {UPLOAD_RULES.maxLabel}
          </p>
        </div>

        <span className="vyra-btn vyra-btn-secondary vyra-upload__browse" aria-hidden="true">
          Choose file
        </span>

        <input
          ref={inputRef}
          className="vyra-upload__input"
          type="file"
          accept={`${UPLOAD_RULES.accept},${UPLOAD_RULES.extensions.join(',')}`}
          disabled={disabled}
          onChange={(event) => {
            accept(event.target.files?.[0])
            // reset so choosing the same file twice still fires a change
            event.target.value = ''
          }}
          tabIndex={-1}
          aria-hidden="true"
        />
      </div>

      {shown && (
        <p className="vyra-upload__error" role="alert">
          {shown.message}
        </p>
      )}

      {fileName && !shown && (
        <p className="vyra-upload__selected">
          <span className="vyra-upload__selected-dot" aria-hidden="true" />
          {fileName}
        </p>
      )}
    </div>
  )
}

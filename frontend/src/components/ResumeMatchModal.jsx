import { useEffect, useRef } from "react"

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * @param {string} value
 * @returns {string}
 */
const formatUploadedAt = (value) => {
  if (!value) return ""
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ""
  return parsed.toLocaleDateString()
}

/**
 * @param {object} props
 * @param {Array<{ id: string, name: string, processingStatus?: string, uploadedAt?: string }>} props.resumes
 * @param {string} props.selectedResumeId
 * @param {(resumeId: string) => void} props.onSelectResume
 * @param {boolean} props.submitting
 * @param {string} props.error
 * @param {{ fileName?: string } | null} [props.lastMatch]
 * @param {() => void} props.onClose
 * @param {() => void} props.onSubmit
 */
export default function ResumeMatchModal({
  resumes,
  selectedResumeId,
  onSelectResume,
  submitting,
  error,
  lastMatch = null,
  onClose,
  onSubmit,
}) {
  const dialogRef = useRef(null)
  const closeButtonRef = useRef(null)
  const readyResumes = resumes.filter(
    (r) => r.processingStatus === "READY",
  )
  const hasResumes = readyResumes.length > 0
  const canSubmit = Boolean(selectedResumeId) && !submitting

  useEffect(() => {
    const firstOption = dialogRef.current?.querySelector(
      ".resume-match-modal__radio",
    )
    if (firstOption) {
      firstOption.focus()
      return
    }
    closeButtonRef.current?.focus()
  }, [])

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        if (submitting) return
        e.preventDefault()
        onClose()
        return
      }
      if (e.key !== "Tab") return
      const dialog = dialogRef.current
      if (!dialog) return
      const focusable = Array.from(
        dialog.querySelectorAll(FOCUSABLE_SELECTOR),
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
        return
      }
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [submitting, onClose])

  const handleBackdropClick = () => {
    if (submitting) return
    onClose()
  }

  const handleSubmitClick = () => {
    if (!canSubmit) return
    onSubmit()
  }

  return (
    <div
      className="resume-match-modal__backdrop"
      onClick={handleBackdropClick}
      role="presentation"
    >
      <div
        className="resume-match-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="resume-match-modal-title"
        aria-describedby="resume-match-modal-hint"
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="resume-match-modal__header">
          <h2
            className="resume-match-modal__title"
            id="resume-match-modal-title"
          >
            Check resume match
          </h2>
          <button
            type="button"
            className="resume-match-modal__close"
            onClick={onClose}
            disabled={submitting}
            ref={closeButtonRef}
            aria-label="Close resume match dialog"
          >
            ×
          </button>
        </div>

        <p className="resume-match-modal__hint" id="resume-match-modal-hint">
          {hasResumes
            ? "Pick the resume to score against this job. We write the score, three strengths and three gaps back to the board."
            : "No processed resumes yet. Upload a PDF or DOCX from the Resumes panel — we will analyze it once processing finishes."}
        </p>

        {lastMatch?.fileName ? (
          <p className="resume-match-modal__last">
            Last analyzed with {lastMatch.fileName}
          </p>
        ) : null}

        {hasResumes ? (
          <div
            className="resume-match-modal__list"
            role="radiogroup"
            aria-labelledby="resume-match-modal-title"
          >
            {readyResumes.map((resume) => {
              const uploadedAt = formatUploadedAt(resume.uploadedAt)
              return (
                <label className="resume-match-modal__option" key={resume.id}>
                  <input
                    type="radio"
                    className="resume-match-modal__radio"
                    name="resume-match-resume"
                    value={resume.id}
                    checked={selectedResumeId === resume.id}
                    onChange={() => onSelectResume(resume.id)}
                    disabled={submitting}
                  />
                  <span className="resume-match-modal__option-text">
                    <span className="resume-match-modal__option-name">
                      {resume.name}
                    </span>
                    {uploadedAt ? (
                      <span className="resume-match-modal__option-meta">
                        Uploaded {uploadedAt}
                      </span>
                    ) : null}
                  </span>
                </label>
              )
            })}
          </div>
        ) : null}

        <div className="resume-match-modal__error" aria-live="polite">
          {error ? (
            <p className="auth-form-error">{error}</p>
          ) : null}
        </div>

        <div className="resume-match-modal__actions">
          {hasResumes ? (
            <button
              type="button"
              className="dashboard-accent-btn"
              onClick={handleSubmitClick}
              disabled={!canSubmit}
              aria-busy={submitting ? "true" : undefined}
            >
              {submitting ? (
                <>
                  <span>Analyzing</span>
                  <span className="page-loading__dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                </>
              ) : (
                "Start analysis"
              )}
            </button>
          ) : null}
          <button
            type="button"
            className="board-table__cancel-edit"
            onClick={onClose}
            disabled={submitting}
          >
            {hasResumes ? "Cancel" : "Close"}
          </button>
        </div>
      </div>
    </div>
  )
}

import { useRef, useState } from 'react'

type Finding = {
  id: string
  title: string
  description: string
  category: string
  value?: string | number | null
  unit?: string | null
  source_excerpt?: string | null
  line_number?: number | null
}

type DocumentSummary = {
  id: string
  original_filename: string
  mime_type: string
  file_size: number
  processing_status: string
  created_at?: string | null
}

type Report = {
  id: string
  title: string
  processing_status: string
  extracted_text?: string | null
  summary?: string | null
  uncertainties?: string[]
  safety_note?: string | null
}

type Detail = {
  document: DocumentSummary
  report?: Report | null
  findings: Finding[]
}

const API = '/api/v1'

export function WorkspacePage() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [documents, setDocuments] = useState<DocumentSummary[]>([])
  const [integrity, setIntegrity] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const userId = import.meta.env.VITE_VYRA_USER_ID as string | undefined

  async function loadDocuments() {
    if (!userId) {
      throw new Error('Local development user is not configured.')
    }

    const response = await fetch(
      `${API}/documents?user_id=${encodeURIComponent(userId)}`,
    )

    if (!response.ok) {
      throw new Error(`Could not load documents (${response.status}).`)
    }

    setDocuments(await response.json())
  }

  async function uploadDocument() {
    // VYRA_PDF_VALIDATION
    if (file && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('Only PDF documents are supported.')
      return
    }

    if (file && file.type && file.type !== 'application/pdf') {
      setError('Please select a valid PDF document.')
      return
    }

    if (!file || !userId) {
      setError('Choose a file and check the local user configuration.')
      return
    }

    setBusy(true)
    setError('')
    setIntegrity('')
    setDetail(null)

    try {
      const form = new FormData()
      form.append('user_id', userId)
      form.append('file', file)

      const response = await fetch(`${API}/documents`, {
        method: 'POST',
        body: form,
      })

      const body = await response.json()

      if (!response.ok) {
        throw new Error(
          body?.detail || body?.error?.message || `Upload failed (${response.status}).`,
        )
      }

      setDetail(body as Detail)
      await loadDocuments()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.')
    } finally {
      setBusy(false)
    }
  }

  async function openDocument(id: string) {
    setBusy(true)
    setError('')
    setIntegrity('')

    try {
      const response = await fetch(
        `${API}/documents/${encodeURIComponent(id)}`,
      )

      if (!response.ok) {
        throw new Error(`Could not open document (${response.status}).`)
      }

      setDetail(await response.json())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open document.')
    } finally {
      setBusy(false)
    }
  }

  async function verifyDocument(id: string) {
    setIntegrity('')

    try {
      const response = await fetch(
        `${API}/documents/verify/${encodeURIComponent(id)}`,
      )

      if (!response.ok) {
        throw new Error(`Verification failed (${response.status}).`)
      }

      const result = await response.json()

      setIntegrity(
        `${result.matches ? 'Integrity check passed' : 'Integrity check did not match'} — ${result.reason}`,
      )
    } catch (err) {
      setIntegrity(err instanceof Error ? err.message : 'Verification failed.')
    }
  }

  return (
    <section className="vyra-workspace">
      <header className="vyra-workspace__intro">
        <p className="vyra-workspace__eyebrow">VYRA / PRIVATE WORKSPACE</p>
        <h1>Understand the details.<br /><em>Keep the context.</em></h1>
        <p>Upload a document to begin a structured, traceable review.</p>
      </header>

      <div className="vyra-workspace__grid">
        <section className="vyra-workspace__panel">
          <p className="vyra-workspace__eyebrow">01 / NEW DOCUMENT</p>
          <h2>Bring a document into focus.</h2>

          <input
            ref={inputRef}
            type="file"
            accept=".pdf,application/pdf"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />

          <p className="vyra-workspace__filename">
            {file ? file.name : 'No document selected'}
          </p>

          <button
            type="button"
            disabled={!file || busy}
            onClick={uploadDocument}
          >
            {busy ? 'Working…' : 'Upload and analyse'}
          </button>

          <button
            type="button"
            className="vyra-workspace__secondary"
            onClick={() => inputRef.current?.click()}
          >
            Choose another file
          </button>

          {error && <p className="vyra-workspace__error" role="alert">{error}</p>}
        </section>

        <section className="vyra-workspace__panel">
          <p className="vyra-workspace__eyebrow">02 / YOUR DOCUMENTS</p>
          <h2>Recent records.</h2>

          <button
            type="button"
            className="vyra-workspace__secondary"
            onClick={() => loadDocuments().catch((err) => setError(err.message))}
          >
            Refresh documents
          </button>

          {documents.length === 0 ? (
            <p className="vyra-workspace__muted">
              No documents loaded yet. Refresh to check your records.
            </p>
          ) : (
            <ul className="vyra-workspace__documents">
              {documents.map((doc) => (
                <li key={doc.id}>
                  <button type="button" onClick={() => openDocument(doc.id)}>
                    <strong>{doc.original_filename}</strong>
                    <span>{doc.processing_status}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {detail && (
        <section className="vyra-workspace__results">
          <p className="vyra-workspace__eyebrow">03 / DOCUMENT REPORT</p>
          <h2>{detail.report?.title || detail.document.original_filename}</h2>

          <p className="vyra-workspace__muted">
            Status: {detail.report?.processing_status || detail.document.processing_status}
          </p>

          {detail.report?.summary && (
            <div className="vyra-workspace__result-block">
              <h3>Summary</h3>
              <p>{detail.report.summary}</p>
            </div>
          )}

          {detail.report?.safety_note && (
            <div className="vyra-workspace__result-block">
              <h3>Important context</h3>
              <p>{detail.report.safety_note}</p>
            </div>
          )}

          <div className="vyra-workspace__result-block">
            <h3>Extracted findings ({detail.findings?.length ?? 0})</h3>

            {!detail.findings?.length ? (
              <p className="vyra-workspace__muted">
                No findings were returned for this document.
              </p>
            ) : detail.findings.map((finding) => (
              <article className="vyra-workspace__finding" key={finding.id}>
                <h4>{finding.title}</h4>
                <p>{finding.description}</p>
                <p className="vyra-workspace__muted">
                  {finding.category}
                  {finding.value != null ? ` · ${finding.value} ${finding.unit || ''}` : ''}
                </p>
                {finding.source_excerpt && (
                  <blockquote>{finding.source_excerpt}</blockquote>
                )}
              </article>
            ))}
          </div>

          {!!detail.report?.uncertainties?.length && (
            <div className="vyra-workspace__result-block">
              <h3>Uncertainties</h3>
              <ul>
                {detail.report.uncertainties.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          <button
            type="button"
            onClick={() => verifyDocument(detail.document.id)}
          >
            Verify document integrity
          </button>

          {integrity && (
            <p className="vyra-workspace__integrity">{integrity}</p>
          )}
        </section>
      )}

      <p className="vyra-workspace__disclaimer">
        VYRA organises document information for educational understanding.
        It does not provide a diagnosis or replace professional medical advice.
      </p>
    </section>
  )
}


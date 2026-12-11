import * as stylex from "@stylexjs/stylex"
import { lazy, Suspense, useCallback, useId, useRef, useState } from "react"
import { Button } from "#components/button/button"
import { styles as s } from "#components/document-preview/office/office-preview.stylex"
import { formatOfficeCause } from "#internal/office-preview/office-errors"
import type {
  OfficeDocumentKind,
  OfficePrepareRequest,
  OfficePrepareResult,
  WorkbookView,
} from "#internal/office-preview/office-protocol"

const PresentationPreview = lazy(
  () => import("#components/document-preview/office/presentation"),
)
const WordDocumentPreview = lazy(
  () => import("#components/document-preview/office/word-document"),
)
const SpreadsheetPreview = lazy(
  () => import("#components/document-preview/office/spreadsheet"),
)

type PreparedOffice = {
  readonly kind: OfficeDocumentKind
  readonly bytes: ArrayBuffer
  readonly view: WorkbookView | undefined
}

function OfficePasswordPrompt({
  incorrect,
  onSubmit,
}: {
  readonly incorrect: boolean
  readonly onSubmit: (password: string) => void
}) {
  const statusId = useId()
  const inputRef = useRef<HTMLInputElement | null>(null)
  return (
    <form
      {...stylex.props(s.centered)}
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        const value = inputRef.current?.value ?? ""
        if (inputRef.current) inputRef.current.value = ""
        if (value.length > 0) onSubmit(value)
      }}
    >
      <p
        id={statusId}
        role={incorrect ? "alert" : "status"}
        {...stylex.props(s.statusTitle)}
      >
        {incorrect
          ? "Incorrect password. Try again."
          : "This file requires a password."}
      </p>
      <div {...stylex.props(s.passwordRow)}>
        <input
          ref={inputRef}
          type="password"
          name="password"
          aria-label="File password"
          aria-describedby={statusId}
          autoComplete="off"
          autoFocus
          required
          placeholder="Password"
          {...stylex.props(s.passwordInput)}
        />
        <Button type="submit" variant="solid">
          Unlock
        </Button>
      </div>
    </form>
  )
}

export default function OfficeDocumentPreview({
  kind,
  bytes,
  showNotes = false,
  onDetails,
  onHasNotesChange,
}: {
  readonly kind: OfficeDocumentKind
  readonly bytes: Uint8Array
  readonly showNotes?: boolean
  readonly onDetails?: (details: string) => void
  readonly onHasNotesChange?: (hasNotes: boolean) => void
}) {
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(
    null,
  )
  const [error, setError] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<PreparedOffice>()
  const submitPassword = useRef<((password: string) => void) | null>(null)

  const handleDetails = useCallback(
    (text: string) => {
      onDetails?.(text)
    },
    [onDetails],
  )

  const handleError = useCallback((cause: Error) => {
    setError(formatOfficeCause(cause))
  }, [])

  const attachPrepare = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined
      setIncorrectPassword(null)
      setError(null)
      setPrepared(undefined)
      onDetails?.("")
      onHasNotesChange?.(false)

      const controller = new AbortController()
      const worker = new Worker(
        new URL("./office-prepare.worker.ts", import.meta.url),
        { type: "module" },
      )
      const fail = (message: string) => {
        if (!controller.signal.aborted) setError(message)
        controller.abort()
        worker.terminate()
      }

      const startTimeout = () =>
        setTimeout(
          () =>
            fail(
              "This document took too long to preview. Download it to open in another app.",
            ),
          30_000,
        )

      let timer: ReturnType<typeof setTimeout> | undefined = startTimeout()

      submitPassword.current = (password) => {
        if (timer !== undefined) clearTimeout(timer)
        timer = startTimeout()
        const request: OfficePrepareRequest = { type: "unlock", password }
        worker.postMessage(request)
      }

      worker.addEventListener("error", () =>
        fail("Could not load the Office viewer."),
      )
      worker.addEventListener("messageerror", () =>
        fail("Could not read the Office viewer response."),
      )
      worker.addEventListener(
        "message",
        (event: MessageEvent<OfficePrepareResult>) => {
          if (controller.signal.aborted) return
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          const message = event.data
          if (message.type === "password") {
            setIncorrectPassword(message.incorrect)
            return
          }
          if (message.type === "error") {
            fail(message.message)
            return
          }
          setPrepared({
            kind: message.kind,
            bytes: message.bytes,
            view: message.view,
          })
          worker.terminate()
        },
      )

      const buffer = bytes.slice().buffer
      const openRequest: OfficePrepareRequest = {
        type: "open",
        kind,
        bytes: buffer,
      }
      worker.postMessage(openRequest, [buffer])

      return () => {
        submitPassword.current = null
        controller.abort()
        worker.terminate()
        if (timer !== undefined) clearTimeout(timer)
      }
    },
    [bytes, kind, onDetails, onHasNotesChange],
  )

  return (
    <div
      ref={attachPrepare}
      data-office-preview=""
      data-office-kind={kind}
      {...stylex.props(s.root)}
    >
      {error ? (
        <div role="alert" {...stylex.props(s.centered)}>
          <p {...stylex.props(s.statusTitle)}>No preview for this file</p>
          <p {...stylex.props(s.statusText)}>
            {error} Download it to open in another app.
          </p>
        </div>
      ) : incorrectPassword !== null ? (
        <OfficePasswordPrompt
          incorrect={incorrectPassword}
          onSubmit={(password) => {
            setIncorrectPassword(null)
            submitPassword.current?.(password)
          }}
        />
      ) : !prepared ? (
        <div {...stylex.props(s.centered)}>
          <p {...stylex.props(s.statusText)} role="status">
            Loading document…
          </p>
        </div>
      ) : (
        <Suspense
          fallback={
            <div {...stylex.props(s.centered)}>
              <p {...stylex.props(s.statusText)} role="status">
                Loading viewer…
              </p>
            </div>
          }
        >
          {prepared.kind === "xlsx" && prepared.view ? (
            <SpreadsheetPreview
              bytes={prepared.bytes}
              view={prepared.view}
              onDetails={handleDetails}
              onError={handleError}
            />
          ) : prepared.kind === "docx" ? (
            <WordDocumentPreview
              bytes={prepared.bytes}
              onDetails={handleDetails}
              onError={handleError}
            />
          ) : (
            <PresentationPreview
              bytes={prepared.bytes}
              showNotes={showNotes}
              onHasNotesChange={onHasNotesChange}
              onDetails={handleDetails}
              onError={handleError}
            />
          )}
        </Suspense>
      )}
    </div>
  )
}

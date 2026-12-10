import { decryptOffice } from "#internal/office-preview/office-encryption"
import { isCompoundOfficeFile } from "#internal/office-preview/office-encrypted-streams"
import {
  OfficePreviewError,
  officeErrorMessage,
} from "#internal/office-preview/office-errors"
import { prepareOfficeArchive } from "#internal/office-preview/office-prepare"
import type {
  OfficeDocumentKind,
  OfficePrepareRequest,
  OfficePrepareResult,
} from "#internal/office-preview/office-protocol"

let pending:
  | { readonly kind: OfficeDocumentKind; readonly bytes: ArrayBuffer }
  | undefined

function reply(result: OfficePrepareResult) {
  const transfer = result.type === "ready" ? [result.bytes] : []
  self.postMessage(result, { transfer })
}

async function openArchive(
  kind: OfficeDocumentKind,
  source: ArrayBuffer,
  password?: string,
) {
  try {
    const bytes = isCompoundOfficeFile(source)
      ? decryptOffice(source, password)
      : source
    const prepared = await prepareOfficeArchive(bytes, kind)
    pending = undefined
    reply({
      type: "ready",
      kind,
      bytes: prepared.bytes,
      view: prepared.view,
    })
  } catch (cause) {
    if (cause instanceof OfficePreviewError) {
      if (
        cause.code === "password-required" ||
        cause.code === "password-incorrect"
      ) {
        reply({
          type: "password",
          incorrect: cause.code === "password-incorrect",
        })
        return
      }
      reply({
        type: "error",
        code: cause.code,
        message: officeErrorMessage(cause.code),
      })
      return
    }
    reply({
      type: "error",
      code: "parse-failed",
      message:
        cause instanceof Error && cause.message.length > 0
          ? cause.message
          : officeErrorMessage("parse-failed"),
    })
  }
}

self.addEventListener(
  "message",
  (event: MessageEvent<OfficePrepareRequest>) => {
    const message = event.data
    if (message.type === "open") {
      pending = { kind: message.kind, bytes: message.bytes }
      void openArchive(message.kind, message.bytes)
      return
    }
    if (message.type === "unlock" && pending) {
      void openArchive(pending.kind, pending.bytes, message.password)
    }
  },
)

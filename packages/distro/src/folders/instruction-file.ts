import {
  SpaceFolderError,
  type SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const readPreparedFolderInstructions = (input: {
  readonly root: string
  readonly folderId: SpaceFolderId
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const fail = (message: string) =>
      new SpaceFolderError({
        code: "manifest_invalid",
        folderId: input.folderId,
        message,
      })
    const root = yield* fs.realPath(input.root)
    const file = path.join(root, "AGENTS.md")
    if (!(yield* fs.exists(file)))
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "managed_path_missing",
          folderId: input.folderId,
          message:
            "AGENTS.md is absent from the exact admitted Folder version.",
        }),
      )
    if ((yield* fs.realPath(file)) !== file)
      return yield* Effect.fail(
        fail(
          "Folder instructions must be one exact file, without symlink traversal.",
        ),
      )
    const stat = yield* fs.stat(file)
    if (stat.type !== "File")
      return yield* Effect.fail(
        fail("Folder instructions must be a regular file."),
      )
    const bytes = yield* fs.readFile(file)
    if (BigInt(bytes.byteLength) !== stat.size || bytes.includes(0))
      return yield* Effect.fail(
        fail("Folder instructions changed during reading or are not text."),
      )
    const content = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: () => fail("Folder instructions are not canonical UTF-8 text."),
    })
    const digest = yield* crypto.digest("SHA-256", bytes)
    return {
      relativePath: "AGENTS.md" as const,
      content,
      contentDigest: `sha256:${Hex.encode(digest)}`,
      contentByteLength: bytes.byteLength,
      encoding: "utf-8" as const,
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceFolderError
        ? cause
        : new SpaceFolderError({
            code: "provider_unavailable",
            folderId: input.folderId,
            message: "The exact Folder instructions could not be read.",
            cause,
          }),
    ),
  )

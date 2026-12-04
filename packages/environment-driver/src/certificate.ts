import { createHash } from "node:crypto"
import { COMPUTER_CERTIFICATE_SECRET_REF } from "@outer/gate/contracts/computer-addresses"
import { Effect, FileSystem, Path } from "effect"
import { driverError } from "#environment-driver/contracts"

const SECRET_STORE_FOLDER = ["data", "secret-store", "encrypted-file"]

export const computerCertificateSecretFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const store = path.join(root, ...SECRET_STORE_FOLDER)
    const name = `${createHash("sha256").update(COMPUTER_CERTIFICATE_SECRET_REF).digest("hex")}.json`
    const scopes = yield* fs
      .readDirectory(store)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const found: Array<string> = []
    for (const scope of scopes) {
      const file = path.join(store, scope, name)
      if (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))
        found.push(file)
    }
    if (found.length === 0)
      return yield* driverError(
        "invalid_input",
        "This Gateway has made no certificate of its own yet; start it with its Network option on first.",
      )
    return found
  })

export const forgetComputerCertificate = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* Effect.forEach(files, (file) => fs.remove(file), {
      discard: true,
    }).pipe(
      Effect.mapError(() =>
        driverError(
          "operation_failed",
          "The Gateway's certificate secret could not be removed.",
        ),
      ),
    )
    return files.length
  })

import { generateKeyPairSync } from "node:crypto"
import { createServer } from "node:net"
import { Effect, FileSystem, Path } from "effect"
import { driverError } from "#environment-driver/contracts"

const SPOOL_FOLDER = "update-spool"
const KEEP_REQUEST = "commit.request"
const LOOPBACK = "127.0.0.1"

export type HostedUpdates = {
  readonly channel: string
  readonly releaseServer: string
  readonly signingKeys: ReadonlyArray<string>
}

export const updateSpoolOf = (path: Path.Path, gatewayRoot: string) =>
  path.join(gatewayRoot, SPOOL_FOLDER)

const releaseServerThatOffersNothing = Effect.gen(function* () {
  const server = createServer((inbound) => inbound.destroy())
  yield* Effect.addFinalizer(() => Effect.sync(() => server.close()))
  const port = yield* Effect.callback<number, ReturnType<typeof driverError>>(
    (resume) => {
      const failed = () =>
        resume(
          Effect.fail(
            driverError(
              "unavailable",
              "The release server that offers nothing could not listen on a loopback port.",
            ),
          ),
        )
      server.once("error", failed)
      server.listen(0, LOOPBACK, () => {
        server.off("error", failed)
        const address = server.address()
        if (typeof address === "object" && address !== null)
          resume(Effect.succeed(address.port))
        else failed()
      })
    },
  )
  return `http://${LOOPBACK}:${port}/`
})

export const hostedUpdatesWithNoRelease = Effect.gen(function* () {
  const releaseServer = yield* releaseServerThatOffersNothing
  const signingKey = yield* Effect.sync(() =>
    generateKeyPairSync("ed25519")
      .publicKey.export({ type: "spki", format: "der" })
      .toString("base64"),
  )
  return {
    channel: "local",
    releaseServer,
    signingKeys: [signingKey],
  } satisfies HostedUpdates
})

export const emptyUpdateSpool = (spool: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(spool, { recursive: true, mode: 0o700 })
    yield* fs.remove(path.join(spool, KEEP_REQUEST), { force: true })
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The Gateway's update spool could not be made empty before its update.",
      ),
    ),
  )

export const keepRequested = (spool: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs
      .exists(path.join(spool, KEEP_REQUEST))
      .pipe(Effect.orElseSucceed(() => false))
  })

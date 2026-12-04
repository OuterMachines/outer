import {
  OwnerOsAccountResolver,
  ownerOsAccountResolverLayer,
} from "#outer/execution-host/owner-os-account"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  refuseRealHarnessHome,
  resolveHostLoginAccount,
} from "@outer/services/execution-host"
import {
  BunChildProcessSpawner,
  BunFileSystem,
  BunPath,
} from "@effect/platform-bun"
import { Context, Data, Effect, Fiber, Layer, Ref, Stream } from "effect"

const PERSON_SHELL_FALLBACK_PATH: ReadonlyArray<string> = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
]

const SHELL_BOOTSTRAP_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
const PATH_START = "__OUTER_LOGIN_SHELL_PATH_START__"
const PATH_END = "__OUTER_LOGIN_SHELL_PATH_END__"
const PATH_PRINTED = new RegExp(`${PATH_START}(.*)${PATH_END}`, "u")

class PersonShellPathUnread extends Data.TaggedError("PersonShellPathUnread")<{
  readonly message: string
}> {}

export class PersonShellPath extends Context.Service<
  PersonShellPath,
  { readonly entries: Effect.Effect<ReadonlyArray<string>> }
>()("@outer/distro/PersonShellPath") {}

function absoluteEntries(printed: string) {
  return [
    ...new Set(printed.split(":").filter((entry) => entry.startsWith("/"))),
  ]
}

const loginShellPath = Effect.gen(function* () {
  const account = yield* resolveHostLoginAccount(
    yield* (yield* OwnerOsAccountResolver).current(),
  )
  yield* refuseRealHarnessHome({
    environment: { HOME: account.homeDirectory },
    homeRequired: true,
  })
  const environmentProjection =
    yield* makeRuntimeExecutableEnvironmentProjection({
      projectionClass: "ambient_login_shell_bootstrap",
      launchDeclaration: {
        HOME: account.homeDirectory,
        USER: account.username,
        LOGNAME: account.username,
        SHELL: account.loginShell,
        PATH: SHELL_BOOTSTRAP_PATH,
        TMPDIR: "/tmp",
      },
    })
  const shell = yield* spawnProjectedCommand(
    makeProjectedCommand(
      account.loginShell,
      ["-ilc", `printf '\\n%s%s%s\\n' ${PATH_START} "$PATH" ${PATH_END}`],
      {
        environmentProjection,
        cwd: account.homeDirectory,
        stdin: "ignore",
      },
    ),
  )
  const printed = yield* Stream.mkString(Stream.decodeText(shell.stdout)).pipe(
    Effect.forkScoped,
  )
  yield* Stream.runDrain(shell.stderr)
  yield* shell.exitCode
  const entries = absoluteEntries(
    PATH_PRINTED.exec(yield* Fiber.join(printed))?.[1] ?? "",
  )
  if (entries.length === 0)
    return yield* new PersonShellPathUnread({
      message: `${account.loginShell} printed no PATH.`,
    })
  return entries
})

const loginShellPathWithin = (limit: "5 seconds" | "20 seconds") =>
  Effect.scoped(loginShellPath).pipe(
    Effect.timeoutOrElse({
      duration: limit,
      orElse: () =>
        Effect.fail(
          new PersonShellPathUnread({
            message: `The login shell did not answer within ${limit}.`,
          }),
        ),
    }),
  )

const shellProcessLayer = Layer.mergeAll(
  BunChildProcessSpawner.layer,
  BunFileSystem.layer,
  BunPath.layer,
).pipe(Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)))

export const personShellPathLayer = Layer.effect(
  PersonShellPath,
  Effect.gen(function* () {
    const current = yield* Ref.make(PERSON_SHELL_FALLBACK_PATH)
    yield* loginShellPathWithin("5 seconds").pipe(
      Effect.catch(() => loginShellPathWithin("20 seconds")),
      Effect.flatMap((entries) =>
        Ref.set(current, entries).pipe(
          Effect.andThen(
            Effect.logInfo(
              "Tasks' commands on this computer take the PATH the login shell gives.",
              { path: entries.join(":") },
            ),
          ),
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The login shell's PATH could not be read, so Tasks' commands on this computer take the fixed PATH.",
          { path: PERSON_SHELL_FALLBACK_PATH.join(":"), cause },
        ),
      ),
      Effect.forkScoped,
    )
    return PersonShellPath.of({ entries: Ref.get(current) })
  }),
).pipe(
  Layer.provide(Layer.mergeAll(ownerOsAccountResolverLayer, shellProcessLayer)),
)

export function runnableEntries(
  entries: ReadonlyArray<string>,
  folders: ReadonlyArray<string>,
) {
  return entries.filter((entry) =>
    folders.some(
      (folder) => entry === folder || entry.startsWith(`${folder}/`),
    ),
  )
}

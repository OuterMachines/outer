import {
  makeWitnessProcessEnvironment,
  type WitnessProcessEnvironment,
} from "@outer/process-environment/host"
import { createHash } from "node:crypto"
import {
  type HostExecServer,
  HostExecServers,
} from "@outer/services/host-process"
import { Config, Effect, Layer, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  RuntimePackAmbientProbe,
  RuntimePackAmbientProbeError,
  type RuntimePackAmbientProbeCandidate,
} from "#outer/runtime-packs/ambient-witness"

import { resolveRuntimePackAmbientClosurePath } from "#outer/runtime-packs/ambient-closure-path"

type RuntimePackLocalAmbientRegistration = {
  readonly executablePath: string
  readonly provenanceClass:
    | "operating-system"
    | "signed-application"
    | "package-manager"
    | "operator-managed"
  readonly provenanceIdentity: string
}

type RuntimePackLocalAmbientProbeOptions = {
  readonly applicationRegistrations?: Readonly<
    Record<string, RuntimePackLocalAmbientRegistration>
  >
  readonly packageManagerRecords?: Readonly<
    Record<string, RuntimePackLocalAmbientRegistration>
  >
  readonly operatingSystemExecutables?: Readonly<
    Record<string, RuntimePackLocalAmbientRegistration>
  >
  readonly environment?: Readonly<Record<string, string>>
  readonly homebrewPrefixes?: ReadonlyArray<string>
}

const SYSTEM_AMBIENT_ROOTS =
  process.platform === "win32"
    ? ["C:\\Program Files", "C:\\Windows\\System32"]
    : [
        "/usr/bin",
        "/bin",
        "/usr/local/bin",
        "/usr/lib",
        "/usr/libexec",
        "/usr/share",
        "/usr/local/lib",
        "/usr/local/libexec",
        "/usr/local/share",
        "/opt/homebrew/bin",
        "/opt/homebrew/Cellar",
        "/Applications",
        "/Library/Developer/CommandLineTools",
      ]

const NIX_STORE = "/nix/store"

const accountValue = (name: string, accepts: (value: string) => boolean) =>
  Config.String(name).pipe(
    Config.option,
    Effect.map(Option.filter(accepts)),
    Effect.orElseSucceed(() => Option.none<string>()),
  )

const accountHome = accountValue("HOME", (value) => value.startsWith("/"))
const accountUser = accountValue("USER", (value) =>
  /^[A-Za-z0-9._-]+$/u.test(value),
)

const accountAmbientRoots = Effect.gen(function* () {
  if (process.platform === "win32") return []
  const home = yield* accountHome
  return [
    ...Option.match(home, {
      onNone: () => [],
      onSome: (folder) => [`${folder}/.local/share`],
    }),
    NIX_STORE,
  ]
})

const accountLinkPlaces = (name: string) =>
  Effect.gen(function* () {
    if (process.platform === "win32") return []
    const home = yield* accountHome
    const user = yield* accountUser
    return [
      ...Option.match(home, {
        onNone: () => [],
        onSome: (folder) => [
          `${folder}/.local/bin/${name}`,
          `${folder}/.nix-profile/bin/${name}`,
        ],
      }),
      ...Option.match(user, {
        onNone: () => [],
        onSome: (account) => [`/etc/profiles/per-user/${account}/bin/${name}`],
      }),
      `/nix/var/nix/profiles/default/bin/${name}`,
      `/run/current-system/sw/bin/${name}`,
    ]
  })

export function runtimePackComputerAmbientRoots(
  candidates?: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const listed = candidates ?? [
      ...SYSTEM_AMBIENT_ROOTS,
      ...(yield* accountAmbientRoots),
    ]
    const roots = yield* Effect.forEach(listed, (root) =>
      fileSystem.realPath(root).pipe(
        Effect.map((canonical) => (canonical === root ? [root] : [])),
        Effect.orElseSucceed((): string[] => []),
      ),
    )
    return [...new Set(roots.flat())]
  })
}

function probeError(
  code: RuntimePackAmbientProbeError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackAmbientProbeError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

type AmbientProbeIdentity =
  | {
      readonly selectedComputerId: string
      readonly registration: RuntimePackLocalAmbientRegistration
      readonly primary: string
    }
  | {
      readonly kind: "homebrew-cellar-link"
      readonly prefix: string
      readonly candidate: string
      readonly executablePath: string
    }
  | {
      readonly kind: "executable-name"
      readonly value: string
      readonly executablePath: string
    }
  | {
      readonly kind: "account-executable-name"
      readonly value: string
      readonly link: string
      readonly executablePath: string
    }

function fingerprint(value: AmbientProbeIdentity) {
  return `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`
}

const PROBE_ADMISSION = new TextEncoder().encode("{}")

function runBoundedCommand(input: {
  readonly server: HostExecServer
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly environmentProjection: WitnessProcessEnvironment
  readonly cwd: string
  readonly timeoutMilliseconds: number
  readonly maximumOutputBytes: number
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const child = yield* input.server.spawn({
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        env: Object.fromEntries(
          input.environmentProjection.entries.map((entry) => [
            entry.name,
            entry.value,
          ]),
        ),
        admission: PROBE_ADMISSION,
      })
      const stdout: Array<Uint8Array> = []
      const stderr: Array<Uint8Array> = []
      let outputBytes = 0
      for (;;) {
        const output = yield* child.output
        if (output.kind === "exit") {
          if (output.exitCode !== 0 || output.exitSignal !== undefined)
            return yield* probeError(
              "unavailable",
              `Ambient witness command exited with ${output.exitSignal ?? output.exitCode ?? "unknown"}.`,
            )
          break
        }
        outputBytes += output.payload.byteLength
        if (outputBytes > input.maximumOutputBytes)
          return yield* probeError(
            "unsafe",
            "Ambient witness command exceeded its output bound.",
          )
        ;(output.kind === "stdout" ? stdout : stderr).push(output.payload)
      }
      return {
        stdout: Buffer.concat(stdout).toString("utf8").trim(),
        stderr: Buffer.concat(stderr).toString("utf8").trim(),
      }
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: input.timeoutMilliseconds,
      orElse: () =>
        Effect.fail(
          probeError(
            "timeout",
            "Ambient witness command exceeded its deadline.",
          ),
        ),
    }),
    Effect.mapError((cause) =>
      cause instanceof RuntimePackAmbientProbeError
        ? cause
        : probeError(
            "unavailable",
            "Ambient witness command could not be started.",
            cause,
          ),
    ),
  )
}

export function runtimePackLocalAmbientProbeLayer(
  options: RuntimePackLocalAmbientProbeOptions = {},
) {
  return Layer.effect(
    RuntimePackAmbientProbe,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const execServers = yield* HostExecServers

      const regularExecutable = (candidate: string) =>
        Effect.gen(function* () {
          const linked = yield* Effect.match(fileSystem.readLink(candidate), {
            onFailure: () => false,
            onSuccess: () => true,
          })
          if (linked) return null
          const exists = yield* fileSystem.exists(candidate)
          if (!exists) return null
          const stat = yield* fileSystem.stat(candidate)
          return stat.type === "File" && (stat.mode & 0o111) !== 0
            ? yield* fileSystem.realPath(candidate)
            : null
        }).pipe(Effect.catch(() => Effect.succeed(null)))

      const searchExecutable = (name: string, roots: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const candidates = roots.flatMap((root) => [
            path.join(root, name),
            path.join(root, "bin", name),
            path.join(root, "Contents", "MacOS", name),
          ])
          const resolved = yield* Effect.forEach(
            candidates,
            regularExecutable,
            { concurrency: "unbounded" },
          )
          return [...new Set(resolved.filter((value) => value !== null))].sort()
        })

      const searchAccountExecutable = (
        name: string,
        roots: ReadonlyArray<string>,
      ) =>
        Effect.gen(function* () {
          const found = yield* Effect.forEach(
            yield* accountLinkPlaces(name),
            (link) =>
              Effect.gen(function* () {
                const linked = yield* Effect.match(fileSystem.readLink(link), {
                  onFailure: () => false,
                  onSuccess: () => true,
                })
                if (!linked) return null
                const executablePath = yield* fileSystem.realPath(link)
                if (
                  !roots.some((root) =>
                    executablePath.startsWith(`${root}${path.sep}`),
                  )
                )
                  return null
                const stat = yield* fileSystem.stat(executablePath)
                if (stat.type !== "File" || (stat.mode & 0o111) === 0)
                  return null
                return {
                  executablePath,
                  provenanceClass: "operator-managed" as const,
                  provenanceIdentity: fingerprint({
                    kind: "account-executable-name",
                    value: name,
                    link,
                    executablePath,
                  }),
                }
              }).pipe(Effect.catch(() => Effect.succeed(null))),
            { concurrency: "unbounded" },
          )
          return found.filter((registration) => registration !== null)
        })

      const homebrewPrefixes = new Set(
        (
          options.homebrewPrefixes ??
          (process.platform === "darwin"
            ? ["/opt/homebrew", "/usr/local"]
            : ["/home/linuxbrew/.linuxbrew"])
        ).map((prefix) => path.resolve(prefix)),
      )

      const homebrewExecutable = (candidate: string, root: string) =>
        Effect.gen(function* () {
          if (
            path.basename(root) !== "bin" ||
            path.dirname(candidate) !== root
          ) {
            return null
          }
          const prefix = path.dirname(root)
          if (!homebrewPrefixes.has(prefix)) return null
          const linked = yield* Effect.match(fileSystem.readLink(candidate), {
            onFailure: () => false,
            onSuccess: () => true,
          })
          if (!linked) return null
          const executablePath = yield* fileSystem.realPath(candidate)
          const cellarRoot = path.join(prefix, "Cellar")
          const relative = path.relative(cellarRoot, executablePath)
          if (
            relative.length === 0 ||
            relative.startsWith(`..${path.sep}`) ||
            relative === ".." ||
            path.isAbsolute(relative)
          ) {
            return null
          }
          const stat = yield* fileSystem.stat(executablePath)
          if (stat.type !== "File" || (stat.mode & 0o111) === 0) return null
          return {
            executablePath,
            provenanceClass: "package-manager" as const,
            provenanceIdentity: fingerprint({
              kind: "homebrew-cellar-link",
              prefix,
              candidate,
              executablePath,
            }),
          }
        }).pipe(Effect.catch(() => Effect.succeed(null)))

      const searchHomebrewExecutable = (
        name: string,
        roots: ReadonlyArray<string>,
      ) =>
        Effect.forEach(
          roots,
          (root) => homebrewExecutable(path.join(root, name), root),
          { concurrency: "unbounded" },
        ).pipe(
          Effect.map((registrations) =>
            registrations.filter((registration) => registration !== null),
          ),
        )

      const developerToolPath = (input: {
        readonly name: string
        readonly candidate: string
        readonly packId: string
        readonly witnessId: string
        readonly selectedComputerId: string
        readonly allowedRoots: ReadonlyArray<string>
        readonly timeoutMilliseconds: number
        readonly maximumOutputBytes: number
      }) =>
        process.platform !== "darwin" ||
        input.candidate !== path.join("/usr/bin", input.name)
          ? Effect.succeed(input.candidate)
          : Effect.gen(function* () {
              const linked = yield* fileSystem.stat(input.candidate)
              if (Option.getOrElse(linked.nlink, () => 1) < 2)
                return input.candidate
              const found = yield* runBoundedCommand({
                server: yield* execServers.open,
                command: "/usr/bin/xcrun",
                args: ["--find", input.name],
                environmentProjection: yield* makeWitnessProcessEnvironment({
                  packId: input.packId,
                  witnessId: input.witnessId,
                  selectedComputerId: input.selectedComputerId,
                  declaredNames: [],
                  values: {},
                }),
                cwd: "/usr/bin",
                timeoutMilliseconds: input.timeoutMilliseconds,
                maximumOutputBytes: input.maximumOutputBytes,
              })
              const resolved = yield* regularExecutable(found.stdout)
              return resolved !== null &&
                input.allowedRoots.some((root) =>
                  resolved.startsWith(`${root}/`),
                )
                ? resolved
                : input.candidate
            }).pipe(Effect.orElseSucceed(() => input.candidate))

      return RuntimePackAmbientProbe.of({
        discover: (input) =>
          Effect.gen(function* () {
            const registrations: RuntimePackLocalAmbientRegistration[] = []
            for (const discovery of input.witness.discovery) {
              if (discovery.kind === "executable-name") {
                const registered =
                  options.operatingSystemExecutables?.[discovery.value]
                if (registered) registrations.push(registered)
                const found = yield* searchExecutable(
                  discovery.value,
                  input.allowedRoots,
                )
                for (const executablePath of yield* Effect.forEach(
                  found,
                  (candidate) =>
                    developerToolPath({
                      name: discovery.value,
                      candidate,
                      packId: input.packId,
                      witnessId: input.witness.witnessId,
                      selectedComputerId: input.selectedComputerId,
                      allowedRoots: input.allowedRoots,
                      timeoutMilliseconds: input.timeoutMilliseconds,
                      maximumOutputBytes: input.maximumOutputBytes,
                    }),
                )) {
                  registrations.push({
                    executablePath,
                    provenanceClass: "operator-managed",
                    provenanceIdentity: fingerprint({
                      kind: discovery.kind,
                      value: discovery.value,
                      executablePath,
                    }),
                  })
                }
                registrations.push(
                  ...(yield* searchHomebrewExecutable(
                    discovery.value,
                    input.allowedRoots,
                  )),
                )
              } else if (discovery.kind === "account-executable-name") {
                registrations.push(
                  ...(yield* searchAccountExecutable(
                    discovery.value,
                    input.allowedRoots,
                  )),
                )
              } else if (discovery.kind === "application-registration") {
                const registered =
                  options.applicationRegistrations?.[discovery.value]
                if (registered) registrations.push(registered)
              } else {
                const registered =
                  options.packageManagerRecords?.[discovery.value]
                if (registered) registrations.push(registered)
              }
            }
            const distinct = [
              ...new Map(
                registrations.map((registration) => [
                  `${registration.provenanceClass}:${registration.provenanceIdentity}:${registration.executablePath}`,
                  registration,
                ]),
              ).values(),
            ].sort((left, right) =>
              left.executablePath.localeCompare(right.executablePath),
            )
            if (distinct.length > input.maximumCandidates) {
              return yield* Effect.fail(
                probeError(
                  "unsafe",
                  "Ambient discovery exceeded its candidate bound.",
                ),
              )
            }
            if (distinct.length === 0) return []
            const server = yield* execServers.open
            return yield* Effect.forEach(
              distinct,
              (registration) =>
                Effect.gen(function* () {
                  const primary = yield* regularExecutable(
                    registration.executablePath,
                  )
                  if (!primary) {
                    return yield* Effect.fail(
                      probeError(
                        "unavailable",
                        "Registered ambient executable is unavailable or not executable.",
                      ),
                    )
                  }
                  const entrypoints: Array<{ name: string; path: string }> = []
                  for (const name of input.witness.requiredEntrypoints) {
                    const candidate =
                      name === input.witness.versionCommand.executableName
                        ? primary
                        : yield* regularExecutable(
                            path.join(path.dirname(primary), name),
                          )
                    if (!candidate) {
                      return yield* Effect.fail(
                        probeError(
                          "unavailable",
                          `Ambient entrypoint ${name} is unavailable beside the registered executable.`,
                        ),
                      )
                    }
                    entrypoints.push({ name, path: candidate })
                  }
                  const environment = Object.fromEntries(
                    input.witness.requiredEnvironment.map((name) => [
                      name,
                      options.environment?.[name] ?? "",
                    ]),
                  )
                  if (
                    Object.values(environment).some((value) => value === "")
                  ) {
                    return yield* Effect.fail(
                      probeError(
                        "unavailable",
                        "Ambient witness environment is incomplete.",
                      ),
                    )
                  }
                  const environmentProjection =
                    yield* makeWitnessProcessEnvironment({
                      packId: input.packId,
                      witnessId: input.witness.witnessId,
                      selectedComputerId: input.selectedComputerId,
                      declaredNames: input.witness.requiredEnvironment,
                      values: environment,
                    }).pipe(
                      Effect.mapError((cause) =>
                        probeError(
                          "unsafe",
                          "Ambient witness environment declaration is unsafe.",
                          cause,
                        ),
                      ),
                    )
                  const versionEntrypoint = entrypoints.find(
                    ({ name }) =>
                      name === input.witness.versionCommand.executableName,
                  )!
                  const version = yield* runBoundedCommand({
                    server,
                    command: versionEntrypoint.path,
                    args: input.witness.versionCommand.args,
                    environmentProjection,
                    cwd: path.dirname(versionEntrypoint.path),
                    timeoutMilliseconds: input.timeoutMilliseconds,
                    maximumOutputBytes: input.maximumOutputBytes,
                  })
                  const closures = yield* Effect.forEach(
                    input.witness.closureRequirements,
                    (requirement) =>
                      Effect.gen(function* () {
                        const entrypoint = entrypoints.find(
                          ({ name }) =>
                            name === requirement.source.entrypointName,
                        )!
                        if (requirement.source.kind === "entrypoint") {
                          return {
                            closureId: requirement.closureId,
                            path: entrypoint.path,
                          }
                        }
                        const result = yield* runBoundedCommand({
                          server,
                          command: entrypoint.path,
                          args: requirement.source.args,
                          environmentProjection,
                          cwd: path.dirname(entrypoint.path),
                          timeoutMilliseconds: input.timeoutMilliseconds,
                          maximumOutputBytes: input.maximumOutputBytes,
                        })
                        const outputPath =
                          yield* resolveRuntimePackAmbientClosurePath({
                            source: requirement.source,
                            commandOutput: result.stdout,
                            allowedRoots: input.allowedRoots,
                          }).pipe(
                            Effect.provideService(FileSystem, fileSystem),
                            Effect.provideService(Path, path),
                            Effect.mapError((cause) =>
                              probeError(
                                cause.code === "missing"
                                  ? "unavailable"
                                  : "unsafe",
                                cause.message,
                                cause,
                              ),
                            ),
                          )
                        return {
                          closureId: requirement.closureId,
                          path: outputPath,
                          commandOutput: result.stdout,
                        }
                      }),
                    { concurrency: 1 },
                  )
                  return {
                    candidateIdentity: fingerprint({
                      selectedComputerId: input.selectedComputerId,
                      registration,
                      primary,
                    }),
                    versionOutput: version.stdout || version.stderr,
                    entrypoints,
                    closures,
                    provenanceClass: registration.provenanceClass,
                    provenanceIdentity: registration.provenanceIdentity,
                    environment,
                  } satisfies RuntimePackAmbientProbeCandidate
                }),
              { concurrency: 1 },
            )
          }).pipe(
            Effect.scoped,
            Effect.mapError((cause) =>
              cause instanceof RuntimePackAmbientProbeError
                ? cause
                : probeError(
                    "io",
                    `Ambient discovery for ${input.packId} failed.`,
                    cause,
                  ),
            ),
          ),
      })
    }),
  )
}

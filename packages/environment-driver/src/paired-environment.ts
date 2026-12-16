import type { LinkState } from "#environment-driver/link"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { DevicePairingCreatedSchema } from "@outer/gate/contracts/device-pairing"
import {
  ComputerJoinStatusSchema,
  ComputerJoinStartedSchema,
  ComputerPairingInfoSchema,
} from "@outer/gate/contracts/computer-pairing"
import {
  Clock,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import {
  makeEnvironment,
  setUpGatewayAdmin,
} from "#environment-driver/environment"
import { asJson } from "#environment-driver/json"
import {
  DriverError,
  driverError,
  OperationSchemas,
  type DriverCommand,
  type DriverLaunch,
  type StartSchema,
} from "#environment-driver/contracts"
import type { EnvironmentDriverExtensions } from "#environment-driver/extensions"
import {
  awaitBackupTakenAfter,
  copyGatewayDisk,
} from "#environment-driver/restore-backup"
import { requestJson } from "#environment-driver/transport"
import {
  compareJournalInventories,
  readJournalInventory,
} from "#environment-driver/journal-inventory"
import {
  OBSERVED_ITEMS,
  redactObservation,
} from "#environment-driver/observations"
import { evaluateInvariants } from "#environment-driver/invariants"

const PairOverviewSchema = Schema.Struct({
  computer: Schema.Struct({
    identity: Schema.Struct({ computerId: Schema.String }),
  }),
  computers: Schema.Array(
    Schema.Struct({
      pairId: Schema.String,
      computer: Schema.Struct({
        identity: Schema.Struct({ computerId: Schema.String }),
      }),
    }),
  ),
})

type GatewayStopAnswer = {
  stopped: true
  gateway: string
  quit?: true
  retired?: true
}

type LinkAnswer<Relay> = {
  state?: LinkState
  delayMs?: number
  bytesPerSecond?: number
  freezeAfterBytes?: number
  readonly relays: ReadonlyArray<Relay>
}

const PAIRED_OPERATIONS: ReadonlyArray<string> = [
  "env.gateways",
  "env.pair",
  "env.add-gateway",
  "env.copy",
  "env.gateway-stop",
  "env.link",
  "env.remove-computer",
  "env.compare",
  "env.invariants",
  "env.clock",
  "env.stop",
  "inspect.inventory",
]

const CONFIGURED_LINK_OPTION = "core"
const MOST_GATEWAYS = 5
const pairedData = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.Struct({ ok: Schema.Literal(true), data: schema })

const LocalSessionSchema = Schema.Struct({ token: Schema.NonEmptyString })
const LocalUserSchema = pairedData(
  Schema.Struct({
    user: Schema.Struct({
      id: Schema.NonEmptyString,
      contextIdentity: ContextIdentityRefSchema,
    }),
  }),
)

const PairingRefusalSchema = Schema.Struct({
  code: Schema.NonEmptyString,
  message: Schema.String,
})

function requireAnswer(response: {
  readonly status: number
  readonly body: Schema.Json
}) {
  if (response.status >= 200 && response.status < 300)
    return Effect.succeed(response.body)
  const refusal = Schema.decodeUnknownOption(PairingRefusalSchema)(
    response.body,
  )
  return Effect.fail(
    Option.isSome(refusal)
      ? new DriverError({
          code: "operation_failed",
          message: `The public pairing flow was refused (HTTP ${response.status}): ${refusal.value.code}: ${refusal.value.message}`,
          refusal: {
            code: refusal.value.code,
            status: response.status,
            source: "response_code",
          },
        })
      : driverError(
          "operation_failed",
          `The public pairing flow was refused (HTTP ${response.status}).`,
        ),
  )
}

export function makePairedEnvironment(
  config: typeof StartSchema.Type,
  launch: DriverLaunch,
  extensions: EnvironmentDriverExtensions = {},
  secrets: Array<string> = [],
) {
  return Effect.gen(function* () {
    const environmentScope = yield* Effect.scope
    const first = yield* makeEnvironment(
      config,
      launch,
      extensions,
      undefined,
      secrets,
    )
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const gateways = new Map([["first", first]])
    const pairing = yield* Semaphore.make(1)
    let stopped = false
    const stop = pairing.withPermits(1)(
      Effect.gen(function* () {
        stopped = true
        for (const [name, gateway] of gateways)
          if (name !== "first") yield* gateway.quitGateway
        return yield* first.stop
      }),
    )
    const pair = (command: DriverCommand) =>
      pairing.withPermits(1)(
        Effect.gen(function* () {
          if (stopped)
            return yield* driverError(
              "unavailable",
              "The environment has stopped.",
            )
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.pair"],
          )(command.input, { onExcessProperty: "error" })
          const approverName = command.gateway ?? "first"
          const approver = gateways.get(approverName)
          if (
            approver === undefined ||
            gateways.has(value.name) ||
            gateways.size >= MOST_GATEWAYS
          )
            return yield* driverError(
              "invalid_input",
              `Pairing requires an existing approver and one distinct new Gateway name; an environment holds at most ${MOST_GATEWAYS} Gateways.`,
            )
          const sameMachine =
            value.machine === undefined
              ? undefined
              : gateways.get(value.machine)
          if (value.machine !== undefined && sameMachine === undefined)
            return yield* driverError(
              "invalid_input",
              `Gateway ${value.machine} is not in this environment, so no Gateway can start on its machine.`,
            )
          const root = path.join(
            path.resolve(config.root),
            "gateways",
            value.name,
          )
          yield* fs.makeDirectory(path.dirname(root), {
            recursive: true,
            mode: 0o700,
          })
          const scope = yield* Scope.make()
          yield* Scope.addFinalizer(
            environmentScope,
            Scope.close(scope, Exit.void),
          )
          const gateway = yield* makeEnvironment(
            {
              ...config,
              root,
              output: undefined,
              computerId: undefined,
              computerName: value.computerName,
              distribution: value.distribution,
              homeFrom: value.homeFrom ?? config.homeFrom,
              timeoutMs: value.timeoutMs ?? config.timeoutMs,
            },
            launch,
            extensions,
            {
              name: value.name,
              shared: first.shared,
              machineId: sameMachine?.machineId,
              webSignIn: first.credentials(value.person),
              bootstrap: ({ origin, bootstrapSecret }) =>
                Effect.gen(function* () {
                  const approverLink = approver.link
                  const vouchedBy = value.vouchedBy
                  const given = value.code
                  if (given !== undefined) first.shared.secrets.push(given)
                  const admission =
                    given !== undefined
                      ? { code: given }
                      : vouchedBy === undefined
                        ? yield* approver
                            .makeDevicePairing("computer", value.person)
                            .pipe(
                              Effect.flatMap(requireAnswer),
                              Effect.flatMap(
                                Schema.decodeUnknownEffect(
                                  pairedData(DevicePairingCreatedSchema),
                                ),
                              ),
                              Effect.tap((pairing) =>
                                Effect.sync(() =>
                                  first.shared.secrets.push(pairing.data.code),
                                ),
                              ),
                              Effect.map((pairing) => ({
                                code: pairing.data.code,
                              })),
                            )
                        : yield* requestJson({
                            url: `${origin}/gateway/v1/computers/pair/info`,
                          }).pipe(
                            Effect.flatMap(requireAnswer),
                            Effect.flatMap(
                              Schema.decodeUnknownEffect(
                                pairedData(ComputerPairingInfoSchema),
                              ),
                            ),
                            Effect.flatMap((info) =>
                              approver.vouch(vouchedBy, {
                                member: {
                                  kind: "computer",
                                  computerId:
                                    info.data.computer.identity.computerId,
                                },
                                key: {
                                  keyId: info.data.computer.computerKey.keyId,
                                  algorithm: "Ed25519",
                                  publicKeyMultibase:
                                    info.data.computer.computerKey
                                      .publicKeyMultibase,
                                },
                                name: info.data.computer.identity.displayName,
                              }),
                            ),
                            Effect.map((voucher) => ({ voucher })),
                          )
                  const joined = yield* requestJson({
                    url: `${origin}/gateway/v1/computers/pair/join`,
                    method: "POST",
                    body: { address: approverLink.origin, ...admission },
                  }).pipe(
                    Effect.flatMap(requireAnswer),
                    Effect.flatMap(
                      Schema.decodeUnknownEffect(
                        pairedData(ComputerJoinStartedSchema),
                      ),
                    ),
                  )
                  const accepted = yield* requestJson({
                    url: `${origin}/gateway/v1/computers/pair/join/status`,
                    method: "POST",
                    body: {
                      pairId: joined.data.pairId,
                      address: approverLink.origin,
                    },
                  }).pipe(
                    Effect.flatMap(requireAnswer),
                    Effect.flatMap(
                      Schema.decodeUnknownEffect(
                        pairedData(ComputerJoinStatusSchema),
                      ),
                    ),
                  )
                  if (
                    accepted.data.status !== "approved" ||
                    accepted.data.computer === null
                  )
                    return yield* driverError(
                      "operation_failed",
                      "The new Gateway did not accept the person's approval.",
                    )
                  const session = yield* requestJson({
                    url: `${origin}/__outer/web/local-token/refresh`,
                    method: "POST",
                    headers: {
                      "x-outer-local-bootstrap-secret": bootstrapSecret,
                    },
                  }).pipe(
                    Effect.flatMap(requireAnswer),
                    Effect.flatMap(
                      Schema.decodeUnknownEffect(LocalSessionSchema),
                    ),
                  )
                  first.shared.secrets.push(session.token)
                  first.shared.nonModelSecrets.push(session.token)
                  const user = yield* requestJson({
                    url: `${origin}/gateway/v1/internal/users/me`,
                    headers: { authorization: `Bearer ${session.token}` },
                  }).pipe(
                    Effect.flatMap(requireAnswer),
                    Effect.flatMap(Schema.decodeUnknownEffect(LocalUserSchema)),
                  )
                  yield* first.observations.append("gateways_paired", {
                    approver: approverName,
                    gateway: value.name,
                    pairId: joined.data.pairId,
                    person: user.data.user.contextIdentity,
                    transport: "loopback_http",
                    ceremony: [
                      given !== undefined
                        ? "given_code"
                        : vouchedBy === undefined
                          ? "computer_pairing"
                          : "app_voucher",
                      "code" in admission
                        ? "join_with_code"
                        : "join_with_voucher",
                      "join_status",
                      "local_token_refresh",
                    ],
                  })
                  return {
                    status: 200,
                    body: {
                      data: { token: session.token, user: user.data.user },
                    },
                  }
                }),
            },
          ).pipe(
            Effect.provideService(Scope.Scope, scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          )
          gateways.set(value.name, gateway)
          return {
            paired: true,
            gateway: value.name,
            approver: approverName,
            origin: gateway.origin,
          }
        }),
      )
    const addGateway = (command: DriverCommand) =>
      pairing.withPermits(1)(
        Effect.gen(function* () {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.add-gateway"],
          )(command.input, { onExcessProperty: "error" })
          if (command.gateway !== undefined)
            return yield* driverError(
              "invalid_input",
              "env.add-gateway starts a Gateway paired with none of the environment's, so no Gateway approves it; leave gateway out.",
            )
          if (
            stopped ||
            gateways.has(value.name) ||
            gateways.size >= MOST_GATEWAYS
          )
            return yield* driverError(
              "invalid_input",
              `Adding a Gateway needs one distinct new Gateway name; an environment holds at most ${MOST_GATEWAYS} Gateways.`,
            )
          const root = path.join(
            path.resolve(config.root),
            "gateways",
            value.name,
          )
          yield* fs.makeDirectory(path.dirname(root), {
            recursive: true,
            mode: 0o700,
          })
          const scope = yield* Scope.make()
          yield* Scope.addFinalizer(
            environmentScope,
            Scope.close(scope, Exit.void),
          )
          const gateway = yield* makeEnvironment(
            {
              ...config,
              root,
              output: undefined,
              computerId: undefined,
              computerName: value.computerName,
              distribution: value.distribution,
              timeoutMs: value.timeoutMs ?? config.timeoutMs,
            },
            launch,
            extensions,
            {
              name: value.name,
              shared: first.shared,
              machineId: undefined,
              bootstrap: ({ origin, bootstrapSecret, password }) =>
                setUpGatewayAdmin({
                  origin,
                  bootstrapSecret,
                  password,
                  name: value.personName,
                }),
            },
          ).pipe(
            Effect.provideService(Scope.Scope, scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          )
          gateways.set(value.name, gateway)
          return {
            added: true,
            gateway: value.name,
            origin: gateway.origin,
            contextIdentity: gateway.session().user.contextIdentity,
          }
        }),
      )
    const restoreOnto = (command: DriverCommand, name: string) =>
      Effect.gen(function* () {
        const value = yield* Schema.decodeUnknownEffect(
          OperationSchemas["env.restore"],
        )(command.input, { onExcessProperty: "error" })
        const source = gateways.get(command.gateway ?? "first")
        if (source === undefined || !source.backups)
          return yield* driverError(
            "invalid_input",
            "Only a Gateway of this environment that takes backups is restored onto another computer.",
          )
        const credentials = source.credentials()
        if (credentials === undefined)
          return yield* driverError(
            "invalid_input",
            "The Gateway's first person has no password the driver holds, so the restored computer cannot be signed in to.",
          )
        const after = new Date(yield* Clock.currentTimeMillis).toISOString()
        const timeoutMs = value.timeoutMs ?? config.timeoutMs ?? 60_000
        const backup = yield* awaitBackupTakenAfter({
          folder: source.backupFolder,
          after,
          timeoutMs,
        })
        return yield* pairing.withPermits(1)(
          Effect.gen(function* () {
            if (stopped || gateways.has(name) || gateways.size >= MOST_GATEWAYS)
              return yield* driverError(
                "invalid_input",
                `Restoring onto another computer needs one distinct new Gateway name; an environment holds at most ${MOST_GATEWAYS} Gateways.`,
              )
            const root = path.join(path.resolve(config.root), "gateways", name)
            yield* fs.makeDirectory(path.dirname(root), {
              recursive: true,
              mode: 0o700,
            })
            const scope = yield* Scope.make()
            yield* Scope.addFinalizer(
              environmentScope,
              Scope.close(scope, Exit.void),
            )
            const gateway = yield* makeEnvironment(
              {
                ...config,
                root,
                output: undefined,
                computerId: undefined,
                computerName: undefined,
                backups: undefined,
                timeoutMs,
              },
              launch,
              extensions,
              {
                name,
                shared: first.shared,
                machineId: undefined,
                restoreFrom: backup,
                bootstrap: ({ origin }) =>
                  requestJson({
                    url: `${origin}/gateway/v1/auth/login`,
                    method: "POST",
                    body: credentials,
                  }),
              },
            ).pipe(
              Effect.provideService(Scope.Scope, scope),
              Effect.onError(() => Scope.close(scope, Exit.void)),
            )
            gateways.set(name, gateway)
            return {
              restored: true,
              backup,
              gateway: name,
              from: command.gateway ?? "first",
              origin: gateway.origin,
            }
          }),
        )
      })
    const copyOnto = (command: DriverCommand) =>
      Effect.gen(function* () {
        const value = yield* Schema.decodeUnknownEffect(
          OperationSchemas["env.copy"],
        )(command.input, { onExcessProperty: "error" })
        const from = command.gateway ?? "first"
        const source = gateways.get(from)
        if (source === undefined)
          return yield* driverError(
            "invalid_input",
            `Gateway ${from} is unavailable, so it cannot be copied.`,
          )
        const timeoutMs = value.timeoutMs ?? config.timeoutMs ?? 60_000
        return yield* pairing.withPermits(1)(
          Effect.gen(function* () {
            if (
              stopped ||
              gateways.has(value.onto) ||
              gateways.size >= MOST_GATEWAYS
            )
              return yield* driverError(
                "invalid_input",
                `Copying a Gateway onto another computer needs one distinct new Gateway name; an environment holds at most ${MOST_GATEWAYS} Gateways.`,
              )
            const disk = source.disk()
            const session = source.session()
            const root = path.join(
              path.resolve(config.root),
              "gateways",
              value.onto,
            )
            const staged = path.join(
              path.resolve(config.root),
              "copies",
              value.onto,
            )
            yield* fs.makeDirectory(path.dirname(root), {
              recursive: true,
              mode: 0o700,
            })
            yield* source.stopGateway
            const copied = yield* copyGatewayDisk({
              from: disk.root,
              to: staged,
            })
            yield* source.execute({
              operation: "env.restart",
              input: { timeoutMs },
              gateway: from,
            })
            const scope = yield* Scope.make()
            yield* Scope.addFinalizer(
              environmentScope,
              Scope.close(scope, Exit.void),
            )
            const gateway = yield* makeEnvironment(
              {
                ...config,
                root,
                output: undefined,
                computerId: undefined,
                computerName: undefined,
                backups: undefined,
                distribution: value.distribution,
                timeoutMs,
              },
              launch,
              extensions,
              {
                name: value.onto,
                shared: first.shared,
                machineId: undefined,
                copyOf: { wrap: disk.wrap, from: staged },
                bootstrap: () =>
                  Effect.succeed({
                    status: 200,
                    body: { data: session },
                  }),
              },
            ).pipe(
              Effect.provideService(Scope.Scope, scope),
              Effect.onError(() => Scope.close(scope, Exit.void)),
            )
            gateways.set(value.onto, gateway)
            return {
              copied: true,
              gateway: value.onto,
              from,
              entries: copied,
              origin: gateway.origin,
            }
          }),
        )
      })
    const captureGatewayFailureLogs = () =>
      gateways.size < 2
        ? Effect.void
        : Effect.forEach(
            [...gateways],
            ([name, selected]) =>
              selected
                .execute({
                  operation: "env.logs",
                  input: { maxCharacters: 65_536 },
                  gateway: name,
                })
                .pipe(
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(
                      Schema.Struct({ lines: Schema.Array(Schema.String) }),
                    ),
                  ),
                  Effect.flatMap(({ lines }) =>
                    first.observations.append("gateway_failure_logs", {
                      gateway: name,
                      logs: lines.slice(-OBSERVED_ITEMS),
                    }),
                  ),
                  Effect.ignore,
                ),
            { concurrency: 1, discard: true },
          )
    const execute = (command: DriverCommand) =>
      Effect.gen(function* () {
        if (
          (command.person !== undefined || command.app !== undefined) &&
          PAIRED_OPERATIONS.includes(command.operation)
        )
          return yield* driverError(
            "invalid_input",
            `${command.operation} does not act as a person or an app; leave person and app out.`,
          )
        if (stopped && command.operation === "env.restart")
          return yield* driverError(
            "unavailable",
            "The environment has stopped.",
          )
        if (command.operation === "env.stop") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.stop"],
          )(command.input, { onExcessProperty: "error" })
          const report = yield* stop
          return yield* asJson(
            value.report === undefined
              ? report
              : yield* first.observations.export(value.report),
          )
        }
        const gateway = gateways.get(command.gateway ?? "first")
        if (gateway === undefined)
          return yield* driverError(
            "invalid_input",
            `Gateway ${command.gateway ?? "first"} is unavailable.`,
          )
        if (command.operation === "scenario.checkpoint") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["scenario.checkpoint"],
          )(command.input, { onExcessProperty: "error" })
          const result = yield* gateway.execute(command)
          if (value.kind === "checkpoint_failed")
            yield* captureGatewayFailureLogs()
          return result
        }
        const inventory = (name: string, taskId: string) => {
          const selected = gateways.get(name)
          return selected === undefined
            ? Effect.fail(
                driverError("invalid_input", `Gateway ${name} is unavailable.`),
              )
            : readJournalInventory(taskId, (input) =>
                selected.execute({
                  operation: "inspect",
                  input,
                  gateway: name,
                }),
              )
        }
        if (command.operation === "inspect.inventory") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["inspect.inventory"],
          )(command.input, { onExcessProperty: "error" })
          return yield* asJson(
            yield* inventory(command.gateway ?? "first", value.taskId),
          )
        }
        if (command.operation === "env.compare") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.compare"],
          )(command.input, { onExcessProperty: "error" })
          if (
            value.target === (command.gateway ?? "first") ||
            !gateways.has(value.target)
          )
            return yield* driverError(
              "invalid_input",
              "Journal comparison requires two distinct owned Gateways.",
            )
          const collectible = new Set(value.collectibleBodies)
          const readSource = inventory(command.gateway ?? "first", value.taskId)
          let source = yield* readSource
          const deadline =
            (yield* Clock.currentTimeMillis) + (value.timeoutMs ?? 0)
          for (;;) {
            const receiver = yield* inventory(value.target, value.taskId).pipe(
              Effect.result,
            )
            const comparison =
              receiver._tag === "Success"
                ? compareJournalInventories(
                    source,
                    receiver.success,
                    value.exact === true,
                    collectible,
                  )
                : {
                    status: "unavailable",
                    source,
                    reason: redactObservation(
                      receiver.failure.message,
                      first.shared.secrets,
                    ),
                  }
            if (
              comparison.status === "complete" ||
              (yield* Clock.currentTimeMillis) >= deadline
            )
              return yield* asJson({
                ...comparison,
                sourceGateway: command.gateway ?? "first",
                receivingGateway: value.target,
              })
            yield* Effect.sleep("500 millis")
            if (value.exact === true) source = yield* readSource
          }
        }
        if (command.operation === "env.gateways") {
          yield* Schema.decodeUnknownEffect(OperationSchemas["env.gateways"])(
            command.input,
            { onExcessProperty: "error" },
          )
          return yield* asJson({
            default: "first",
            gateways: yield* Effect.forEach([...gateways], ([name, selected]) =>
              selected
                .execute({ operation: "env.status", input: {}, gateway: name })
                .pipe(Effect.map((status) => ({ name, status }))),
            ),
          })
        }
        if (command.operation === "env.pair")
          return yield* asJson(yield* pair(command))
        if (command.operation === "env.add-gateway")
          return yield* asJson(yield* addGateway(command))
        if (command.operation === "env.copy")
          return yield* asJson(yield* copyOnto(command))
        if (command.operation === "env.restore") {
          const onto = Schema.decodeUnknownOption(
            Schema.Struct({ onto: Schema.NonEmptyString }),
          )(command.input)
          if (Option.isSome(onto))
            return yield* asJson(yield* restoreOnto(command, onto.value.onto))
        }
        if (command.operation === "env.remove-computer") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.remove-computer"],
          )(command.input, { onExcessProperty: "error" })
          return yield* gateway
            .removeComputer(value.computerId)
            .pipe(Effect.flatMap(requireAnswer))
        }
        const pairIdsBetween = (left: string, right: string) =>
          Effect.gen(function* () {
            const ends = [left, right].map((name) => gateways.get(name))
            const [one, other] = ends
            if (one === undefined || other === undefined)
              return yield* driverError(
                "invalid_input",
                "Name two Gateways of this environment to cut the pairing between.",
              )
            const overviews = yield* Effect.forEach([one, other], (owned) =>
              owned
                .pairOverview()
                .pipe(
                  Effect.flatMap(requireAnswer),
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(pairedData(PairOverviewSchema)),
                  ),
                ),
            )
            const [mine, theirs] = overviews
            if (mine === undefined || theirs === undefined) return []
            return [
              ...mine.data.computers.filter(
                (pair) =>
                  pair.computer.identity.computerId ===
                  theirs.data.computer.identity.computerId,
              ),
              ...theirs.data.computers.filter(
                (pair) =>
                  pair.computer.identity.computerId ===
                  mine.data.computer.identity.computerId,
              ),
            ].map((pair) => pair.pairId)
          })
        const cutPair = (input: {
          readonly gateway: string
          readonly from: string
          readonly state: LinkState | undefined
          readonly oneWay: boolean
        }) =>
          Effect.gen(function* () {
            if (input.state !== "cut" && input.state !== "restored")
              return yield* driverError(
                "invalid_input",
                "A pairing between two Gateways is only cut or restored.",
              )
            const pairIds = [
              ...new Set(yield* pairIdsBetween(input.gateway, input.from)),
            ]
            if (pairIds.length === 0)
              return yield* driverError(
                "invalid_input",
                "Those two Gateways are not paired with each other.",
              )
            const chosen = (
              input.oneWay ? [input.gateway] : [input.gateway, input.from]
            ).flatMap((name) =>
              (gateways.get(name)?.relays ?? []).map((relay) => ({
                gateway: name,
                relay,
              })),
            )
            yield* Effect.forEach(
              chosen,
              ({ relay }) => relay.cutPairs(pairIds, input.state === "cut"),
              { discard: true },
            )
            return {
              state: input.state,
              pairIds,
              relays: chosen.map(({ gateway: name, relay }) => ({
                gateway: name,
                origin: relay.origin,
                pairsCut: relay.pairsCut(),
                refusedForPair: relay.pairRefused(),
              })),
            }
          })
        if (command.operation === "env.link") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.link"],
          )(command.input, { onExcessProperty: "error" })
          if (value.from !== undefined)
            return yield* cutPair({
              gateway: command.gateway ?? "first",
              from: value.from,
              state: value.state,
              oneWay: value.oneWay === true,
            })
          const named = [...gateways].flatMap(([name, owned]) =>
            owned.relays.map((relay) => ({ gateway: name, relay })),
          )
          const chosen = named.filter(
            ({ gateway: name, relay }) =>
              (command.gateway === undefined || command.gateway === name) &&
              (value.option === undefined ||
                (relay.option ?? CONFIGURED_LINK_OPTION) === value.option) &&
              (value.encrypted === undefined ||
                relay.origin.startsWith("https:") === value.encrypted) &&
              (value.address === undefined ||
                new URL(relay.origin).origin === new URL(value.address).origin),
          )
          if (chosen.length === 0)
            return yield* driverError(
              "invalid_input",
              "No link between Gateways matches that option, address or encryption.",
            )
          if (
            gateways.size < 2 &&
            (value.state !== undefined ||
              value.delayMs !== undefined ||
              value.bytesPerSecond !== undefined ||
              value.freezeAfterBytes !== undefined ||
              value.chaos !== undefined) &&
            chosen.some(({ relay }) => relay.option === null)
          )
            return yield* driverError(
              "invalid_input",
              "The pairing link between Gateways exists only once a second Gateway is paired; with one Gateway, name a network option's address with option, address or encrypted.",
            )
          const state = value.state
          if (state !== undefined)
            yield* Effect.forEach(chosen, ({ relay }) => relay.set(state), {
              discard: true,
            })
          const delayMs = value.delayMs
          if (delayMs !== undefined)
            yield* Effect.forEach(chosen, ({ relay }) => relay.delay(delayMs), {
              discard: true,
            })
          const bytesPerSecond = value.bytesPerSecond
          if (bytesPerSecond !== undefined)
            yield* Effect.forEach(
              chosen,
              ({ relay }) => relay.pace(bytesPerSecond),
              { discard: true },
            )
          const freezeAfterBytes = value.freezeAfterBytes
          if (freezeAfterBytes !== undefined)
            yield* Effect.forEach(
              chosen,
              ({ relay }) => relay.freezeAfter(freezeAfterBytes),
              { discard: true },
            )
          const chaos = value.chaos
          if (chaos !== undefined)
            yield* Effect.forEach(
              chosen,
              ({ relay }) => relay.setChaos(chaos),
              {
                discard: true,
              },
            )
          const relays = chosen.map(({ gateway: name, relay }) => ({
            gateway: name,
            origin: relay.origin,
            option: relay.option ?? CONFIGURED_LINK_OPTION,
            state: relay.state(),
            delayMs: relay.delayMs(),
            bytesPerSecond: relay.bytesPerSecond(),
            freezeAfterBytes: relay.freezeAfterBytes(),
            frozen: relay.frozen(),
            connections: relay.connections(),
            refused: relay.refused(),
            hung: relay.hung(),
            unauthorized: relay.unauthorized(),
            chaos: relay.chaosStats(),
            ...relay.carried(),
          }))
          const answer: LinkAnswer<(typeof relays)[number]> = { relays }
          if (state !== undefined) answer.state = state
          if (delayMs !== undefined) answer.delayMs = delayMs
          if (bytesPerSecond !== undefined)
            answer.bytesPerSecond = bytesPerSecond
          if (freezeAfterBytes !== undefined)
            answer.freezeAfterBytes = freezeAfterBytes
          return answer
        }
        if (command.operation === "env.clock") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.clock"],
          )(command.input, { onExcessProperty: "error" })
          if (
            value.advanceMs !== undefined &&
            value.advanceSeconds !== undefined
          )
            return yield* driverError(
              "invalid_input",
              "Provide either advanceMs or advanceSeconds, not both.",
            )
          const byMs =
            value.advanceMs ??
            (value.advanceSeconds === undefined
              ? undefined
              : value.advanceSeconds * 1_000)
          if (value.allGateways === true) {
            const running = [...gateways].filter(
              ([, owned]) => owned.gatewayHealth().running,
            )
            if (running.length === 0)
              return yield* driverError(
                "unavailable",
                "No running Gateway is available for env.clock.",
              )
            const snapshots = yield* Effect.forEach(
              running,
              ([name, owned]) =>
                (byMs === undefined
                  ? owned.clockBridge.get
                  : owned.clockBridge.advance(byMs)
                ).pipe(Effect.map((state) => ({ gateway: name, ...state }))),
              { concurrency: "unbounded" },
            )
            if (byMs !== undefined && value.model !== false)
              first.shared.modelClock.advance(byMs)
            type ClockGroupAnswer = {
              gateways: typeof snapshots
              advancedMs?: number
              modelOffsetMs: number
            }
            const clockAnswer: ClockGroupAnswer = {
              gateways: snapshots,
              modelOffsetMs: first.shared.modelClock.state().offsetMs,
            }
            if (byMs !== undefined) clockAnswer.advancedMs = byMs
            return yield* asJson(clockAnswer)
          }
          const result =
            byMs === undefined
              ? yield* gateway.clockBridge.get
              : yield* gateway.clockBridge.advance(byMs)
          if (
            byMs !== undefined &&
            (value.model === true ||
              (value.model !== false && gateways.size === 1))
          )
            first.shared.modelClock.advance(byMs)
          return yield* asJson({
            gateway: command.gateway ?? "first",
            ...result,
            modelOffsetMs: first.shared.modelClock.state().offsetMs,
          })
        }
        if (command.operation === "env.invariants") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.invariants"],
          )(command.input, { onExcessProperty: "error" })
          type InvariantEvalInput = {
            checks?: (typeof value)["checks"]
            failOnViolation?: boolean
            knownBugs?: (typeof value)["knownBugs"]
            masks?: (typeof value)["masks"]
            model: typeof first.shared.model
            nonModelSecrets: typeof first.shared.nonModelSecrets
            gateways: ReadonlyArray<{
              readonly name: string
              readonly running: boolean
              readonly stopped: boolean
              readonly exitCode: number | null
              readonly signalCode: string | null
              readonly root?: string | undefined
              readonly recentLogs?: string | undefined
            }>
          }
          const invariantInput: InvariantEvalInput = {
            model: first.shared.model,
            nonModelSecrets: first.shared.nonModelSecrets,
            gateways: [...gateways].map(([name, owned]) => ({
              name,
              ...owned.gatewayHealth(),
            })),
          }
          if (value.checks !== undefined) invariantInput.checks = value.checks
          if (value.failOnViolation !== undefined)
            invariantInput.failOnViolation = value.failOnViolation
          if (value.knownBugs !== undefined)
            invariantInput.knownBugs = value.knownBugs
          if (value.masks !== undefined) invariantInput.masks = value.masks
          const report = yield* evaluateInvariants(invariantInput)
          return yield* asJson(report)
        }
        if (command.operation === "env.gateway-stop") {
          const value = yield* Schema.decodeUnknownEffect(
            OperationSchemas["env.gateway-stop"],
          )(command.input, { onExcessProperty: "error" })
          const name = command.gateway ?? "first"
          if (value.retire === true && name === "first")
            return yield* driverError(
              "invalid_input",
              "Only a paired Gateway can be retired; the first Gateway holds the environment.",
            )
          yield* pairing.withPermits(1)(
            (value.quit === true
              ? gateway.quitGateway
              : gateway.stopGateway
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (value.retire === true) gateways.delete(name)
                }),
              ),
            ),
          )
          const stopped: GatewayStopAnswer = { stopped: true, gateway: name }
          if (value.quit === true) stopped.quit = true
          if (value.retire === true) stopped.retired = true
          return stopped
        }
        return yield* gateway.execute(command)
      })
    return {
      environmentId: first.environmentId,
      observations: first.observations,
      stop,
      execute: (command: DriverCommand) =>
        PAIRED_OPERATIONS.includes(command.operation) ||
        (command.operation === "env.restore" &&
          Option.isSome(
            Schema.decodeUnknownOption(
              Schema.Struct({ onto: Schema.NonEmptyString }),
            )(command.input),
          ))
          ? first.observations.append("operation_requested", command).pipe(
              Effect.andThen(execute(command)),
              Effect.tap((result) =>
                first.observations.append("operation_observed", {
                  ...command,
                  result,
                }),
              ),
              Effect.tapError(() =>
                first.observations.append("operation_failed", command),
              ),
            )
          : execute(command).pipe(
              Effect.tapError(() =>
                !["wait", "api.invoke", "api.get", "api.post"].includes(
                  command.operation,
                )
                  ? Effect.void
                  : captureGatewayFailureLogs(),
              ),
            ),
    }
  })
}

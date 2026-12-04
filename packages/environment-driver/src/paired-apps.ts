import {
  ApiClientError,
  apiOperationUrl,
  prepareApiOperation,
} from "@outer/api-client"
import {
  AppIntakeInputSchema,
  AppScopeSchema,
} from "@outer/gate/contracts/apps"
import {
  FleetDevicePublicKeySchema,
  FLEET_DEVICE_PUBLIC_KEY_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-authority"
import { OuterApp, type OuterAppCredential } from "@outer/sdk/apps"
import { Effect, Schema } from "effect"
import {
  driverError,
  type ApiInvocationSchema,
  type Observation,
  type OperationSchemas,
} from "#environment-driver/contracts"
import { selectJson } from "#environment-driver/selection"
import { makeSockets } from "#environment-driver/sockets"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"

const READ_DEADLINE_MS = 30_000

const RefusalSchema = Schema.Struct({
  message: Schema.String,
  status: Schema.optional(Schema.Int),
  code: Schema.optional(Schema.String),
})

function appRefusal(operationId: string) {
  return (cause: unknown) => {
    const refusal = Schema.decodeUnknownOption(RefusalSchema)(cause)
    if (refusal._tag === "None")
      return new ApiClientError({
        code: "transport_unavailable",
        message: "The app's request did not reach the Gateway.",
        operationId,
      })
    const { status, code, message } = refusal.value
    return new ApiClientError({
      code:
        status === 401 || status === 403
          ? "authentication_refused"
          : status === undefined
            ? "transport_unavailable"
            : "operation_refused",
      message: "The Gateway refused the app's request.",
      operationId,
      status,
      refusalCode:
        code !== undefined && /^[a-z][a-z0-9_]{0,95}$/u.test(code)
          ? code
          : undefined,
      refusalMessage: message.slice(0, 2048),
    })
  }
}

const bounded =
  (timeoutMs: number, what: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: `${timeoutMs} millis`,
        orElse: () =>
          Effect.fail(
            driverError(
              "deadline_exceeded",
              `The app's ${what} did not finish before its deadline.`,
            ),
          ),
      }),
    )

export function makePairedApp(input: {
  readonly name: string
  readonly origin: string
  readonly reach: BunFetchRequestInit
  readonly code: string
  readonly timeoutMs: number
  readonly secrets: Array<string>
  readonly append: (
    kind: string,
    value: Schema.Json,
  ) => Effect.Effect<Observation>
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const keys = yield* Effect.tryPromise({
      try: () =>
        globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, false, [
          "sign",
          "verify",
        ]),
      catch: () =>
        driverError("unavailable", "The app's device key could not be made."),
    })
    if (!("privateKey" in keys))
      return yield* driverError(
        "unavailable",
        "The app's device key is not a key pair.",
      )
    const publicKey = yield* Effect.tryPromise({
      try: () => globalThis.crypto.subtle.exportKey("spki", keys.publicKey),
      catch: () =>
        driverError(
          "unavailable",
          "The app's device public key could not be read.",
        ),
    })
    const deviceId = `device:outer-environment-driver:${yield* crypto.randomUUIDv4}`
    const devicePublicKey = yield* Schema.decodeUnknownEffect(
      FleetDevicePublicKeySchema,
    )({
      schemaVersion: FLEET_DEVICE_PUBLIC_KEY_SCHEMA_VERSION,
      deviceId,
      keyId: `${deviceId}:generation:1`,
      algorithm: "Ed25519",
      publicKeyMultibase: `u${Base64Url.encode(new Uint8Array(publicKey))}`,
      generation: 1,
      privateKeyLocation: {
        kind: "device_private_key",
        storage: "platform_credential_store",
        portability: "proof_only",
        exportability: "non_exportable",
      },
      createdAt: new Date().toISOString(),
    })
    let credential: OuterAppCredential | null = null
    const appId = `outer-environment-driver-${input.name}`
    const app = OuterApp.make({
      app: { id: appId, name: input.name, version: null },
      gateway: input.origin,
      fetch: Object.assign(
        (request: string | URL | Request, init?: RequestInit) =>
          fetch(request, { ...init, ...input.reach }),
        fetch,
      ),
      deviceName: `Environment driver ${input.name}`,
      devicePublicKey,
      signProofBytes: (bytes) =>
        Effect.tryPromise({
          try: async () =>
            `u${Base64Url.encode(
              new Uint8Array(
                await globalThis.crypto.subtle.sign(
                  "Ed25519",
                  keys.privateKey,
                  Uint8Array.from(bytes),
                ),
              ),
            )}`,
          catch: () => new Error("The app's device key did not sign."),
        }),
      scopes: AppScopeSchema.literals,
      store: {
        get: () => credential,
        set: (next) => {
          input.secrets.push(next.token)
          credential = next
        },
        delete: () => {
          credential = null
        },
      },
    })
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => app.dispose()).pipe(
        Effect.andThen(
          Effect.sync(() => {
            credential = null
          }),
        ),
      ),
    )
    yield* Effect.tryPromise({
      try: (signal) => app.pair({ code: input.code, signal }),
      catch: appRefusal("apps.pair.create"),
    }).pipe(bounded(input.timeoutMs, "pairing"))
    const invoke = (value: typeof ApiInvocationSchema.Type) =>
      Effect.gen(function* () {
        if (
          value.contractRevision !== undefined ||
          value.correlationId !== undefined
        )
          return yield* driverError(
            "invalid_input",
            "An app speaks its SDK's contract revision and names its own requests; leave contractRevision and correlationId out.",
          )
        const operation = yield* prepareApiOperation(
          value.operationId,
          value.input ?? {},
        )
        if (operation.input.headers !== undefined)
          return yield* driverError(
            "invalid_input",
            "An app's request carries only the SDK's own headers.",
          )
        const url = new URL(
          apiOperationUrl(input.origin, operation.pathname, operation.input),
        )
        const path = `${url.pathname}${url.search}`
        const body = operation.input.body
        const method = operation.contract.method
        if (method !== "GET" && method !== "POST" && method !== "PATCH")
          return yield* driverError(
            "invalid_input",
            `An app sends GET, POST and PATCH requests, not ${method}.`,
          )
        const intake =
          value.operationId === "apps.appIntake.submit"
            ? yield* Schema.decodeUnknownEffect(AppIntakeInputSchema)(
                body,
              ).pipe(
                Effect.mapError(() =>
                  driverError(
                    "invalid_input",
                    "The app's intake body is not an app intake input.",
                  ),
                ),
              )
            : null
        const data = yield* Effect.tryPromise({
          try: (signal) =>
            intake !== null
              ? app.intake.submit(intake, { signal })
              : method === "GET"
                ? app.get(path, Schema.Json, { signal })
                : method === "POST"
                  ? app.post(path, body, Schema.Json, { signal })
                  : app.patch(path, body, Schema.Json, { signal }),
          catch: appRefusal(value.operationId),
        }).pipe(bounded(value.timeoutMs ?? READ_DEADLINE_MS, "request"))
        return { ok: true, operationId: value.operationId, data }
      })
    const read = (value: (typeof OperationSchemas)["api.get"]["Type"]) =>
      (value.address !== undefined || value.pin !== undefined
        ? Effect.fail(
            driverError(
              "invalid_input",
              "An app reads through its own connection; address and pin are for a person's read.",
            ),
          )
        : Effect.void
      ).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: (signal) => app.get(value.path, Schema.Json, { signal }),
            catch: appRefusal("api.get"),
          }),
        ),
        bounded(value.timeoutMs ?? READ_DEADLINE_MS, "read"),
        Effect.flatMap((data) => {
          const result: Schema.Json = {
            path: value.path,
            data: { ok: true, data },
          }
          return value.select === undefined
            ? Effect.succeed(result)
            : selectJson(result, value.select)
        }),
      )
    const sockets = yield* makeSockets({
      connect: (selection) =>
        app.runtimeAsync().then((runtime) => {
          const unsubscribe = runtime.subscribe(selection.onEvent)
          return {
            get runtimeInstanceId() {
              return runtime.runtimeInstanceId()
            },
            request: (request) => runtime.request(request),
            close: () => {
              unsubscribe()
              selection.onClose()
            },
          }
        }),
      append: input.append,
    })
    const view = () => ({
      app: input.name,
      appId,
      status: "paired",
      connectionId: credential?.connectionId ?? null,
    })
    yield* input.append("app_paired", view())
    const vouch = (member: Parameters<typeof app.fleet.vouch>[0]) =>
      Effect.tryPromise({
        try: () => app.fleet.vouch(member),
        catch: () =>
          driverError("unavailable", "The app's device key did not vouch."),
      })
    return {
      view,
      invoke,
      read,
      sockets,
      vouch,
    }
  })
}

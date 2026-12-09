import {
  RECORDS_CHANGED_SPACES_SUBJECT,
  RUNTIME_EVENT_RECORDS_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import { RecordsChangedSchema } from "@outer/gate/contracts/runtime-event-payloads"
import {
  createOuterRuntimeSocketClient,
  type OuterRuntimeSocketClient,
} from "@outer/sdk/gate/client"
import { Effect, Option, Queue, Schema } from "effect"
import type { ServerStatus } from "@/shared/ipc/server-ipc"
import { activeServerAuthToken } from "@main/services/sign-in-token"

const USER_RUNTIME_LEASE_PATH = "/gateway/v1/internal/users/me/runtime/lease"

const decodeRecordsChanged = Schema.decodeUnknownOption(RecordsChangedSchema)

const spacesChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  event.type === RUNTIME_EVENT_RECORDS_CHANGED &&
  Option.exists(
    decodeRecordsChanged(event.properties),
    (changed) =>
      changed.scope === "person" &&
      (changed.more ||
        changed.subjects.includes(RECORDS_CHANGED_SPACES_SUBJECT)),
  )

type Followed = {
  readonly url: string
  readonly client: OuterRuntimeSocketClient
  readonly release: () => void
}

export namespace DesktopGatewayChanges {
  const listeners = new Set<() => void>()
  let followed: Followed | undefined

  const notify = () => {
    for (const listener of listeners) listener()
  }

  const stop = () => {
    const held = followed
    followed = undefined
    if (held === undefined) return
    held.release()
    void held.client.dispose().catch(() => undefined)
  }

  const start = (status: ServerStatus): Followed => {
    const client = createOuterRuntimeSocketClient({
      baseUrl: status.url,
      runtimeLeasePath: USER_RUNTIME_LEASE_PATH,
      resolveAuthToken: () => Effect.runPromise(activeServerAuthToken(status)),
    })
    const releaseEvents = client.subscribe((event) => {
      if (spacesChanged(event)) notify()
    })
    let connected = client.isConnected()
    const releaseState = client.subscribeState(() => {
      const next = client.isConnected()
      if (next && !connected) notify()
      connected = next
    })
    return {
      url: status.url,
      client,
      release: () => {
        releaseEvents()
        releaseState()
      },
    }
  }

  const follow = (status: ServerStatus | null) => {
    if (status === null || listeners.size === 0) return
    if (followed?.url === status.url) return
    stop()
    followed = start(status)
  }

  const subscribe = (status: ServerStatus | null, listener: () => void) => {
    listeners.add(listener)
    follow(status)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) stop()
    }
  }

  export const changes = (status: ServerStatus | null) =>
    Effect.gen(function* () {
      const wakes = yield* Queue.dropping<void>(1)
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          subscribe(status, () => {
            Queue.offerUnsafe(wakes, undefined)
          }),
        ),
        (release) => Effect.sync(release),
      )
      return Queue.take(wakes)
    })
}

// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
// One worker runs per open Office file so layout, recalculation, and painting never block the UI thread.

import {
  OfficePreviewError,
  type OfficePreviewErrorCode,
} from "#internal/office-preview/office-errors"

export type Method<Input, Output> = {
  readonly input: Input
  readonly output: Output
}

type RpcRequest<M> = {
  readonly id: number
  readonly method: keyof M & string
  readonly key?: string | undefined
  readonly input: M[keyof M] extends Method<infer I, infer _O> ? I : never
}

type RpcCancel = { readonly cancel: number }

type RpcResponse<Value> =
  | {
      readonly id: number
      readonly ok: true
      readonly value: Value
      readonly transferred: ReadonlyArray<Transferable>
    }
  | {
      readonly id: number
      readonly ok: false
      readonly superseded: boolean
      readonly code?: OfficePreviewErrorCode
      readonly message: string
    }

/** A value a worker method returns with transferable buffers/bitmaps to move rather than copy. */
export class Transfer<T> {
  readonly value: T
  readonly transfer: ReadonlyArray<Transferable>

  constructor(value: T, transfer: ReadonlyArray<Transferable>) {
    this.value = value
    this.transfer = transfer
  }
}

export class SupersededError extends Error {
  constructor(message = "Replaced by a newer call") {
    super(message)
    this.name = "SupersededError"
  }
}

export class WorkerClosedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "WorkerClosedError"
  }
}

export type CallOptions = {
  /** A newer call with the same key replaces this one while it waits in the worker queue. */
  readonly key?: string
  /** Transferable objects to move to the worker rather than copy. */
  readonly transfer?: ReadonlyArray<Transferable>
  /** Aborts the call and instructs the worker to cancel queued or running work. */
  readonly signal?: AbortSignal
}

type Pending<Value> = {
  readonly settle: (response: RpcResponse<Value>) => void
  readonly reject: (error: Error) => void
}

type ClientState = {
  next: number
  failure: Error | undefined
}

type WorkerMethodInput<M, K extends keyof M> =
  M[K] extends Method<infer Input, infer _Output> ? Input : never

type WorkerMethodOutput<M, K extends keyof M> =
  M[K] extends Method<infer _Input, infer Output> ? Output : never

export type WorkerClient<M> = {
  call<K extends keyof M & string>(
    method: K,
    input: WorkerMethodInput<M, K>,
    options?: CallOptions,
  ): Promise<WorkerMethodOutput<M, K>>
  failed: () => boolean
  close: () => void
}

/** The window's end: calls typed methods on a dedicated module worker. */
export function createWorkerClient<M>(worker: Worker): WorkerClient<M> {
  type AnyOutput = WorkerMethodOutput<M, keyof M>
  const pending = new Map<number, Pending<AnyOutput>>()
  const state: ClientState = { next: 0, failure: undefined }

  const fail = (error: Error) => {
    state.failure ??= error
    for (const call of pending.values()) call.reject(error)
    pending.clear()
    worker.terminate()
  }

  worker.addEventListener(
    "message",
    (event: MessageEvent<RpcResponse<AnyOutput>>) => {
      const call = pending.get(event.data.id)
      if (!call) {
        if (event.data.ok) closeBitmaps(event.data.transferred)
        return
      }
      pending.delete(event.data.id)
      call.settle(event.data)
    },
  )

  worker.addEventListener("error", (event) => {
    fail(
      event.message
        ? new WorkerClosedError(event.message)
        : new OfficePreviewError("office-engine-stopped"),
    )
  })

  worker.addEventListener("messageerror", () => {
    fail(new OfficePreviewError("office-engine-unreadable"))
  })

  const closeTransferBitmaps = (
    transfer: ReadonlyArray<Transferable> | undefined,
  ) => {
    if (!transfer || typeof ImageBitmap === "undefined") return
    for (const item of transfer) {
      if (item instanceof ImageBitmap) {
        try {
          item.close()
        } catch {
          // Ignore already-closed or detached bitmaps.
        }
      }
    }
  }

  return {
    call<K extends keyof M & string>(
      method: K,
      input: WorkerMethodInput<M, K>,
      options: CallOptions = {},
    ): Promise<WorkerMethodOutput<M, K>> {
      if (state.failure) {
        closeTransferBitmaps(options.transfer)
        return Promise.reject(state.failure)
      }
      if (options.signal?.aborted) {
        closeTransferBitmaps(options.transfer)
        return Promise.reject(new WorkerClosedError("The call was aborted"))
      }

      const id = ++state.next

      return new Promise<WorkerMethodOutput<M, K>>((resolve, reject) => {
        const timeout = setTimeout(
          () => fail(new OfficePreviewError("office-timeout")),
          30_000,
        )
        const abort = () => {
          clearTimeout(timeout)
          pending.delete(id)
          reject(new WorkerClosedError("The call was aborted"))
          worker.postMessage({ cancel: id } satisfies RpcCancel, [])
        }

        options.signal?.addEventListener("abort", abort, { once: true })
        pending.set(id, {
          settle: (response) => {
            clearTimeout(timeout)
            options.signal?.removeEventListener("abort", abort)
            if (!response.ok) {
              if (response.superseded) {
                reject(new SupersededError(response.message))
                return
              }
              if (response.code) {
                reject(new OfficePreviewError(response.code))
                return
              }
              reject(new Error(response.message))
              return
            }
            // SAFETY: the worker replies to request `id` with the return value of method `K`.
            resolve(response.value as WorkerMethodOutput<M, K>)
          },
          reject: (error) => {
            clearTimeout(timeout)
            options.signal?.removeEventListener("abort", abort)
            reject(error)
          },
        })

        const payload: RpcRequest<M> = {
          id,
          method,
          key: options.key,
          input,
        }
        try {
          worker.postMessage(payload, [...(options.transfer ?? [])])
        } catch (error) {
          clearTimeout(timeout)
          options.signal?.removeEventListener("abort", abort)
          pending.delete(id)
          closeTransferBitmaps(options.transfer)
          reject(error)
        }
      })
    },
    failed: () => state.failure !== undefined,
    close() {
      fail(new WorkerClosedError("The Office engine was closed"))
    },
  }
}

type ServerState = {
  running: boolean
  current:
    | { readonly id: number; readonly controller: AbortController }
    | undefined
}

type WorkerHandlers<M> = {
  readonly [K in keyof M & string]: (
    input: WorkerMethodInput<M, K>,
    signal: AbortSignal,
  ) =>
    | WorkerMethodOutput<M, K>
    | Transfer<WorkerMethodOutput<M, K>>
    | Promise<WorkerMethodOutput<M, K> | Transfer<WorkerMethodOutput<M, K>>>
}

/** The worker's end: runs RPC calls sequentially while permitting cancellation and key replacement. */
export function serveWorker<M>(handlers: WorkerHandlers<M>) {
  type AnyOutput = WorkerMethodOutput<M, keyof M>
  const queue: Array<RpcRequest<M>> = []
  const state: ServerState = { running: false, current: undefined }

  const reply = (
    response: RpcResponse<AnyOutput>,
    transfer: ReadonlyArray<Transferable> = [],
  ) => {
    self.postMessage(response, { transfer: [...transfer] })
  }

  const run = async () => {
    if (state.running) return
    state.running = true

    while (queue.length > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0)
      })

      const request = queue.shift()
      if (!request) break

      const handler = handlers[request.method]
      const controller = new AbortController()
      state.current = { id: request.id, controller }

      if (!handler) {
        reply({
          id: request.id,
          ok: false,
          superseded: false,
          message: `Unknown method ${request.method}`,
        })
        continue
      }

      // SAFETY: the caller sends each method the input declared for `request.method`.
      const invoke = handler as (
        input: RpcRequest<M>["input"],
        signal: AbortSignal,
      ) =>
        | AnyOutput
        | Transfer<AnyOutput>
        | Promise<AnyOutput | Transfer<AnyOutput>>

      try {
        const result = await invoke(request.input, controller.signal)
        const transfer = result instanceof Transfer ? result.transfer : []
        if (controller.signal.aborted) {
          closeBitmaps(transfer)
          continue
        }
        reply(
          {
            id: request.id,
            ok: true,
            value: result instanceof Transfer ? result.value : result,
            transferred: transfer,
          },
          transfer,
        )
      } catch (cause) {
        if (controller.signal.aborted) continue
        if (cause instanceof OfficePreviewError) {
          reply({
            id: request.id,
            ok: false,
            superseded: false,
            code: cause.code,
            message: cause.message,
          })
        } else {
          reply({
            id: request.id,
            ok: false,
            superseded: false,
            message: cause instanceof Error ? cause.message : String(cause),
          })
        }
      }
    }

    state.running = false
    state.current = undefined
  }

  self.addEventListener(
    "message",
    (event: MessageEvent<RpcRequest<M> | RpcCancel>) => {
      if ("cancel" in event.data) {
        const id = event.data.cancel
        const queued = queue.findIndex((request) => request.id === id)
        if (queued !== -1) queue.splice(queued, 1)
        if (state.current?.id === id) state.current.controller.abort()
        return
      }

      const key = event.data.key
      const replaced =
        key === undefined
          ? -1
          : queue.findIndex((request) => request.key === key)

      if (replaced !== -1) {
        const [old] = queue.splice(replaced, 1)
        if (old) {
          reply({
            id: old.id,
            ok: false,
            superseded: true,
            message: "Replaced by a newer call",
          })
        }
      }

      queue.push(event.data)
      void run()
    },
  )
}

function closeBitmaps(transfer: ReadonlyArray<Transferable>) {
  for (const item of transfer) {
    if (item instanceof ImageBitmap) item.close()
  }
}

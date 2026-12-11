import { placeError } from "@outer/services/place"
import { dlopen, ptr } from "bun:ffi"
import { Effect, FileSystem, Option } from "effect"

const DARWIN = process.platform === "darwin"
const AF_UNIX = 1
const SOCK_STREAM = 1
const SOCK_CLOEXEC = 0x80_000
const SOL_SOCKET = DARWIN ? 0xff_ff : 1
const SCM_RIGHTS = 1
const MSG_DONTWAIT = DARWIN ? 0x80 : 0x40
const MSG_CTRUNC = DARWIN ? 0x20 : 0x08
const MSG_CMSG_CLOEXEC = 0x40_000_000
const FIOCLEX = DARWIN ? 0x20_00_66_01n : 0x54_51n
const POLLIN = 1
const POLLHUP = 0x10
const POLLERR = 0x08
const BACKLOG = 16
const NONCE_BYTES = 128
const CONTROL_BYTES = 64
const SOCKET_PATH_BYTES = DARWIN ? 104 : 108
const ADDRESS_BYTES = 2 + SOCKET_PATH_BYTES
const HEADER_BYTES = DARWIN ? 48 : 56
const CONTROL_HEADER_BYTES = DARWIN ? 12 : 16
const MOST_DRAINED = 32
const MOST_PENDING_CONNECTIONS = 16
const PENDING_CONNECTION_TTL_MS = 5_000

const openLibc = () =>
  dlopen(DARWIN ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    socket: { args: ["i32", "i32", "i32"], returns: "i32" },
    bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
    listen: { args: ["i32", "i32"], returns: "i32" },
    accept: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    recvmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
    poll: { args: ["ptr", "u32", "i32"], returns: "i32" },
    close: { args: ["i32"], returns: "i32" },
    ioctl: { args: ["i32", "u64"], returns: "i32" },
  }).symbols

type Libc = ReturnType<typeof openLibc>

let loaded: Libc | undefined

const pointerOf = (buffer: Buffer) => BigInt(ptr(buffer))

export const closeDescriptor = (descriptor: number) => {
  if (descriptor >= 0 && loaded !== undefined) loaded.close(descriptor)
}

const keptFromChildren = (libc: Libc, descriptor: number) =>
  libc.ioctl(descriptor, FIOCLEX) === 0

const pollStatus = (libc: Libc, descriptor: number, timeoutMs = 0) => {
  const entry = Buffer.alloc(8)
  entry.writeInt32LE(descriptor, 0)
  entry.writeInt16LE(POLLIN, 4)
  if (libc.poll(ptr(entry), 1, timeoutMs) <= 0) return 0
  return entry.readInt16LE(6)
}

const readable = (libc: Libc, descriptor: number, timeoutMs = 0) =>
  (pollStatus(libc, descriptor, timeoutMs) & POLLIN) !== 0

type Received = {
  readonly nonce: string
  readonly descriptors: ReadonlyArray<number>
  readonly truncated: boolean
}

const receiveFrom = (libc: Libc, connection: number): Received | undefined => {
  const data = Buffer.alloc(NONCE_BYTES)
  const vector = Buffer.alloc(16)
  vector.writeBigUInt64LE(pointerOf(data), 0)
  vector.writeBigUInt64LE(BigInt(NONCE_BYTES), 8)
  const control = Buffer.alloc(CONTROL_BYTES)
  const header = Buffer.alloc(HEADER_BYTES)
  header.writeBigUInt64LE(pointerOf(vector), 16)
  header.writeBigUInt64LE(pointerOf(control), 32)
  if (DARWIN) {
    header.writeInt32LE(1, 24)
    header.writeUInt32LE(CONTROL_BYTES, 40)
  } else {
    header.writeBigUInt64LE(1n, 24)
    header.writeBigUInt64LE(BigInt(CONTROL_BYTES), 40)
  }
  const count = Number(
    libc.recvmsg(
      connection,
      ptr(header),
      DARWIN ? MSG_DONTWAIT : MSG_DONTWAIT | MSG_CMSG_CLOEXEC,
    ),
  )
  if (count < 0) return undefined
  const flags = header.readInt32LE(DARWIN ? 44 : 48)
  const controlLength = DARWIN
    ? header.readUInt32LE(40)
    : Number(header.readBigUInt64LE(40))
  const descriptors: Array<number> = []
  if (controlLength >= CONTROL_HEADER_BYTES) {
    const length = DARWIN
      ? control.readUInt32LE(0)
      : Number(control.readBigUInt64LE(0))
    const level = control.readInt32LE(DARWIN ? 4 : 8)
    const type = control.readInt32LE(DARWIN ? 8 : 12)
    if (level === SOL_SOCKET && type === SCM_RIGHTS) {
      const end = Math.min(length, controlLength, CONTROL_BYTES)
      for (let offset = CONTROL_HEADER_BYTES; offset + 4 <= end; offset += 4)
        descriptors.push(control.readInt32LE(offset))
    }
  }
  return {
    nonce: data.subarray(0, count).toString("utf8"),
    descriptors,
    truncated: (flags & MSG_CTRUNC) !== 0,
  }
}

const listenAt = (libc: Libc, socketPath: string) => {
  const pathBytes = Buffer.from(socketPath, "utf8")
  if (pathBytes.byteLength >= SOCKET_PATH_BYTES) return -1
  const address = Buffer.alloc(ADDRESS_BYTES)
  if (DARWIN) {
    address[0] = ADDRESS_BYTES
    address[1] = AF_UNIX
  } else address.writeUInt16LE(AF_UNIX, 0)
  pathBytes.copy(address, 2)
  const descriptor = libc.socket(
    AF_UNIX,
    DARWIN ? SOCK_STREAM : SOCK_STREAM | SOCK_CLOEXEC,
    0,
  )
  if (descriptor < 0) return -1
  if (
    !keptFromChildren(libc, descriptor) ||
    libc.bind(descriptor, ptr(address), ADDRESS_BYTES) !== 0 ||
    libc.listen(descriptor, BACKLOG) !== 0
  ) {
    libc.close(descriptor)
    return -1
  }
  return descriptor
}

export type DescriptorHandover = {
  readonly socketPath: string
  readonly expect: (nonce: string) => void
  readonly take: (nonce: string) => Option.Option<number>
  readonly forget: (nonce: string) => void
}

const handoverFailure = (socketPath: string, message: string) =>
  placeError({
    code: "profile_unavailable",
    message: `Outer could not listen at ${socketPath} for the listeners this computer's places hand it: ${message}`,
  })

export const openDescriptorHandover = (
  socketPath: string,
  options?: { readonly keepsUnexpected: number },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const libc = yield* Effect.try({
      try: () => {
        loaded ??= openLibc()
        return loaded
      },
      catch: () =>
        handoverFailure(
          socketPath,
          "the system's C library could not be loaded",
        ),
    })
    yield* fs.remove(socketPath, { force: true }).pipe(Effect.ignore)
    const listening = yield* Effect.acquireRelease(
      Effect.suspend(() => {
        const descriptor = listenAt(libc, socketPath)
        return descriptor < 0
          ? Effect.fail(
              handoverFailure(
                socketPath,
                "the socket could not be made, bound or listened on",
              ),
            )
          : Effect.succeed(descriptor)
      }),
      (descriptor) =>
        Effect.sync(() => closeDescriptor(descriptor)).pipe(
          Effect.andThen(
            fs.remove(socketPath, { force: true }).pipe(Effect.ignore),
          ),
        ),
    )
    yield* fs
      .chmod(socketPath, 0o600)
      .pipe(
        Effect.mapError((cause) => handoverFailure(socketPath, cause.message)),
      )
    const expected = new Set<string>()
    const arrived = new Map<string, number>()
    const pending: Array<{ readonly descriptor: number; readonly at: number }> =
      []
    const storeReceived = (received: Received | undefined) => {
      if (received === undefined) return
      const [descriptor, ...extra] = received.descriptors
      for (const other of extra) closeDescriptor(other)
      if (descriptor === undefined) return
      const kept =
        expected.has(received.nonce) ||
        (options !== undefined && arrived.size < options.keepsUnexpected)
      if (
        received.truncated ||
        !kept ||
        arrived.has(received.nonce) ||
        !keptFromChildren(libc, descriptor)
      ) {
        closeDescriptor(descriptor)
        return
      }
      arrived.set(received.nonce, descriptor)
    }
    const drainPending = () => {
      const now = Date.now()
      let writeIndex = 0
      for (let i = 0; i < pending.length; i += 1) {
        const entry = pending[i]!
        const status = pollStatus(libc, entry.descriptor, 0)
        if ((status & POLLIN) !== 0) {
          const received = receiveFrom(libc, entry.descriptor)
          closeDescriptor(entry.descriptor)
          storeReceived(received)
          continue
        }
        if (
          (status & (POLLHUP | POLLERR)) !== 0 ||
          now - entry.at >= PENDING_CONNECTION_TTL_MS
        ) {
          closeDescriptor(entry.descriptor)
          continue
        }
        pending[writeIndex] = entry
        writeIndex += 1
      }
      pending.length = writeIndex
    }
    const drain = () => {
      drainPending()
      const now = Date.now()
      for (let drained = 0; drained < MOST_DRAINED; drained += 1) {
        if (!readable(libc, listening)) return
        const connection = libc.accept(listening, null, null)
        if (connection < 0) return
        keptFromChildren(libc, connection)
        const status = pollStatus(libc, connection, 0)
        if ((status & POLLIN) !== 0) {
          const received = receiveFrom(libc, connection)
          closeDescriptor(connection)
          storeReceived(received)
          continue
        }
        if (
          (status & (POLLHUP | POLLERR)) !== 0 ||
          pending.length >= MOST_PENDING_CONNECTIONS
        ) {
          closeDescriptor(connection)
          continue
        }
        pending.push({ descriptor: connection, at: now })
      }
    }
    const handover: DescriptorHandover = {
      socketPath,
      expect: (nonce) => {
        expected.add(nonce)
      },
      take: (nonce) => {
        drain()
        const descriptor = arrived.get(nonce)
        arrived.delete(nonce)
        expected.delete(nonce)
        return descriptor === undefined
          ? Option.none()
          : Option.some(descriptor)
      },
      forget: (nonce) => {
        expected.delete(nonce)
        const descriptor = arrived.get(nonce)
        arrived.delete(nonce)
        if (descriptor !== undefined) closeDescriptor(descriptor)
      },
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const entry of pending) closeDescriptor(entry.descriptor)
        pending.length = 0
        for (const descriptor of arrived.values()) closeDescriptor(descriptor)
        arrived.clear()
        expected.clear()
      }),
    )
    return handover
  })

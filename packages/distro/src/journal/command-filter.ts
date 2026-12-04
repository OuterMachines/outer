const PROBES = 4
const BITS_PER_COMMAND = 16
const SMALLEST_CAPACITY = 256
export const COMMAND_FILTER_LARGEST = 4096

export type CommandFilter = {
  readonly bits: Uint32Array
  readonly capacity: number
  readonly count: number
}

function hashes(commandId: string) {
  let first = 0x811c9dc5
  let second = 0x01000193
  for (let index = 0; index < commandId.length; index += 1) {
    const code = commandId.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second + code, 0x5bd1e995) ^ (second >>> 15)
  }
  return [first >>> 0, (second | 1) >>> 0] as const
}

function positions(filter: CommandFilter, commandId: string) {
  const [first, second] = hashes(commandId)
  const size = filter.bits.length * 32
  return Array.from(
    { length: PROBES },
    (_, probe) => ((first + Math.imul(probe, second)) >>> 0) % size,
  )
}

function set(filter: CommandFilter, commandId: string) {
  for (const position of positions(filter, commandId))
    filter.bits[position >>> 5] =
      (filter.bits[position >>> 5] ?? 0) | (1 << (position & 31))
}

const EVERY_COMMAND: CommandFilter = {
  bits: new Uint32Array(0),
  capacity: 0,
  count: 0,
}

export function commandFilterOf(
  commandIds: ReadonlyArray<string>,
): CommandFilter {
  if (commandIds.length > COMMAND_FILTER_LARGEST) return EVERY_COMMAND
  const capacity = Math.max(SMALLEST_CAPACITY, commandIds.length * 2)
  const filter: CommandFilter = {
    bits: new Uint32Array(Math.ceil((capacity * BITS_PER_COMMAND) / 32)),
    capacity,
    count: commandIds.length,
  }
  for (const commandId of commandIds) set(filter, commandId)
  return filter
}

export function commandFilterHolds(filter: CommandFilter, commandId: string) {
  if (filter.bits.length === 0) return true
  return positions(filter, commandId).every(
    (position) =>
      ((filter.bits[position >>> 5] ?? 0) & (1 << (position & 31))) !== 0,
  )
}

export function commandFilterWith(
  filter: CommandFilter,
  commandId: string,
): CommandFilter | undefined {
  if (commandFilterHolds(filter, commandId)) return filter
  if (filter.count >= filter.capacity) return undefined
  set(filter, commandId)
  return { ...filter, count: filter.count + 1 }
}

export type LineMergeOutcome =
  | { readonly kind: "merged"; readonly bytes: Uint8Array | null }
  | { readonly kind: "clash"; readonly reason: string }

export const LINE_MERGE_BYTES_MAX = 8 * 1024 * 1024

const BINARY_LOOKED_AT_BYTES = 8000
const LINES_MAX = 250_000
const COMPARISONS_MAX = 40_000_000
const LINE_END = "\n"
const FURTHEST = 0x7fffffff

type Hunk = {
  readonly from: number
  readonly to: number
  readonly sideFrom: number
  readonly sideTo: number
}

type Range = { readonly from: number; readonly to: number }

type Budget = { left: number }

const TOO_LARGE: LineMergeOutcome = {
  kind: "clash",
  reason: "it is too large to merge line by line",
}

function sameBytes(left: Uint8Array | null, right: Uint8Array | null) {
  if (left === null || right === null) return left === right
  return Buffer.compare(left, right) === 0
}

function isBinary(bytes: Uint8Array) {
  return bytes.subarray(0, BINARY_LOOKED_AT_BYTES).includes(0)
}

function linesOf(bytes: Uint8Array) {
  const text = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).toString("latin1")
  const lines: Array<string> = []
  let start = 0
  while (start < text.length) {
    const end = text.indexOf(LINE_END, start)
    const next = end === -1 ? text.length : end + 1
    lines.push(text.slice(start, next))
    start = next
  }
  return lines
}

function numbered(sides: ReadonlyArray<ReadonlyArray<string>>) {
  const numbers = new Map<string, number>()
  return sides.map((lines) =>
    Int32Array.from(lines, (line) => {
      const known = numbers.get(line)
      if (known !== undefined) return known
      numbers.set(line, numbers.size)
      return numbers.size - 1
    }),
  )
}

type Split = { readonly old: number; readonly next: number }

function splitBetween(
  old: Int32Array,
  next: Int32Array,
  oldRange: Range,
  nextRange: Range,
  forward: Int32Array,
  backward: Int32Array,
  budget: Budget,
): Split | null {
  const offset = next.length + 1
  const lowest = oldRange.from - nextRange.to
  const highest = oldRange.to - nextRange.from
  const forwardStart = oldRange.from - nextRange.from
  const backwardStart = oldRange.to - nextRange.to
  const odd = ((forwardStart - backwardStart) & 1) !== 0
  let forwardLow = forwardStart
  let forwardHigh = forwardStart
  let backwardLow = backwardStart
  let backwardHigh = backwardStart
  forward[offset + forwardStart] = oldRange.from
  backward[offset + backwardStart] = oldRange.to
  while (budget.left > 0) {
    if (forwardLow > lowest) {
      forwardLow -= 1
      forward[offset + forwardLow - 1] = -1
    } else forwardLow += 1
    if (forwardHigh < highest) {
      forwardHigh += 1
      forward[offset + forwardHigh + 1] = -1
    } else forwardHigh -= 1
    for (let diagonal = forwardHigh; diagonal >= forwardLow; diagonal -= 2) {
      const left = forward[offset + diagonal - 1]!
      const above = forward[offset + diagonal + 1]!
      const reached = left >= above ? left + 1 : above
      let oldAt = reached
      let nextAt = reached - diagonal
      while (
        oldAt < oldRange.to &&
        nextAt < nextRange.to &&
        old[oldAt] === next[nextAt]
      ) {
        oldAt += 1
        nextAt += 1
      }
      budget.left -= 1 + oldAt - reached
      forward[offset + diagonal] = oldAt
      if (
        odd &&
        backwardLow <= diagonal &&
        diagonal <= backwardHigh &&
        backward[offset + diagonal]! <= oldAt
      )
        return { old: oldAt, next: nextAt }
    }
    if (backwardLow > lowest) {
      backwardLow -= 1
      backward[offset + backwardLow - 1] = FURTHEST
    } else backwardLow += 1
    if (backwardHigh < highest) {
      backwardHigh += 1
      backward[offset + backwardHigh + 1] = FURTHEST
    } else backwardHigh -= 1
    for (let diagonal = backwardHigh; diagonal >= backwardLow; diagonal -= 2) {
      const left = backward[offset + diagonal - 1]!
      const above = backward[offset + diagonal + 1]!
      const reached = left < above ? left : above - 1
      let oldAt = reached
      let nextAt = reached - diagonal
      while (
        oldAt > oldRange.from &&
        nextAt > nextRange.from &&
        old[oldAt - 1] === next[nextAt - 1]
      ) {
        oldAt -= 1
        nextAt -= 1
      }
      budget.left -= 1 + reached - oldAt
      backward[offset + diagonal] = oldAt
      if (
        !odd &&
        forwardLow <= diagonal &&
        diagonal <= forwardHigh &&
        oldAt <= forward[offset + diagonal]!
      )
        return { old: oldAt, next: nextAt }
    }
  }
  return null
}

function markChanged(
  old: Int32Array,
  next: Int32Array,
  oldChanged: Uint8Array,
  nextChanged: Uint8Array,
  budget: Budget,
) {
  const size = old.length + next.length + 3
  const forward = new Int32Array(size)
  const backward = new Int32Array(size)
  const pending: Array<{ readonly old: Range; readonly next: Range }> = [
    {
      old: { from: 0, to: old.length },
      next: { from: 0, to: next.length },
    },
  ]
  for (
    let ranges = pending.pop();
    ranges !== undefined;
    ranges = pending.pop()
  ) {
    let oldFrom = ranges.old.from
    let oldTo = ranges.old.to
    let nextFrom = ranges.next.from
    let nextTo = ranges.next.to
    while (
      oldFrom < oldTo &&
      nextFrom < nextTo &&
      old[oldFrom] === next[nextFrom]
    ) {
      oldFrom += 1
      nextFrom += 1
    }
    while (
      oldFrom < oldTo &&
      nextFrom < nextTo &&
      old[oldTo - 1] === next[nextTo - 1]
    ) {
      oldTo -= 1
      nextTo -= 1
    }
    if (oldFrom === oldTo) {
      nextChanged.fill(1, nextFrom, nextTo)
      continue
    }
    if (nextFrom === nextTo) {
      oldChanged.fill(1, oldFrom, oldTo)
      continue
    }
    const split = splitBetween(
      old,
      next,
      { from: oldFrom, to: oldTo },
      { from: nextFrom, to: nextTo },
      forward,
      backward,
      budget,
    )
    if (split === null) return false
    pending.push(
      {
        old: { from: split.old, to: oldTo },
        next: { from: split.next, to: nextTo },
      },
      {
        old: { from: oldFrom, to: split.old },
        next: { from: nextFrom, to: split.next },
      },
    )
  }
  return true
}

function changedBetween(old: Int32Array, next: Int32Array, budget: Budget) {
  const inOld = new Set(old)
  const inNext = new Set(next)
  const oldShared: Array<number> = []
  const nextShared: Array<number> = []
  const oldChanged = Uint8Array.from(old, (line, index) => {
    if (!inNext.has(line)) return 1
    oldShared.push(index)
    return 0
  })
  const nextChanged = Uint8Array.from(next, (line, index) => {
    if (!inOld.has(line)) return 1
    nextShared.push(index)
    return 0
  })
  const oldMarks = new Uint8Array(oldShared.length)
  const nextMarks = new Uint8Array(nextShared.length)
  const whole = markChanged(
    Int32Array.from(oldShared, (index) => old[index]!),
    Int32Array.from(nextShared, (index) => next[index]!),
    oldMarks,
    nextMarks,
    budget,
  )
  if (!whole) return null
  for (const [at, index] of oldShared.entries())
    if (oldMarks[at] === 1) oldChanged[index] = 1
  for (const [at, index] of nextShared.entries())
    if (nextMarks[at] === 1) nextChanged[index] = 1
  return { oldChanged, nextChanged }
}

function gapsOf(changed: Uint8Array) {
  const gaps: Array<boolean> = [false]
  for (const mark of changed)
    if (mark === 1) gaps[gaps.length - 1] = true
    else gaps.push(false)
  return gaps
}

type Run = { start: number; end: number; kept: number }

function canMoveUp(run: Run, lines: Int32Array) {
  return run.start > 0 && lines[run.start - 1] === lines[run.end - 1]
}

function moveUp(run: Run, changed: Uint8Array) {
  run.start -= 1
  run.end -= 1
  run.kept -= 1
  changed[run.start] = 1
  changed[run.end] = 0
  while (run.start > 0 && changed[run.start - 1] === 1) run.start -= 1
}

function canMoveDown(run: Run, lines: Int32Array) {
  return run.end < lines.length && lines[run.start] === lines[run.end]
}

function moveDown(run: Run, changed: Uint8Array) {
  changed[run.start] = 0
  changed[run.end] = 1
  run.start += 1
  run.end += 1
  run.kept += 1
  while (run.end < changed.length && changed[run.end] === 1) run.end += 1
}

function settleRun(
  run: Run,
  lines: Int32Array,
  changed: Uint8Array,
  otherGaps: ReadonlyArray<boolean>,
) {
  let size = -1
  let highestEnd = run.end
  let besideOther = false
  while (size !== run.end - run.start) {
    size = run.end - run.start
    while (canMoveUp(run, lines)) moveUp(run, changed)
    highestEnd = run.end
    besideOther = otherGaps[run.kept] === true
    while (canMoveDown(run, lines)) {
      moveDown(run, changed)
      if (otherGaps[run.kept] === true) besideOther = true
    }
  }
  if (besideOther && run.end !== highestEnd)
    while (otherGaps[run.kept] !== true) moveUp(run, changed)
}

function settleRuns(
  lines: Int32Array,
  changed: Uint8Array,
  otherChanged: Uint8Array,
) {
  const otherGaps = gapsOf(otherChanged)
  let at = 0
  let kept = 0
  while (at < lines.length) {
    if (changed[at] === 0) {
      at += 1
      kept += 1
      continue
    }
    const run: Run = { start: at, end: at, kept }
    while (run.end < lines.length && changed[run.end] === 1) run.end += 1
    settleRun(run, lines, changed, otherGaps)
    at = run.end
    kept = run.kept
  }
}

function hunksBetween(old: Int32Array, next: Int32Array, budget: Budget) {
  const changed = changedBetween(old, next, budget)
  if (changed === null) return null
  const { nextChanged, oldChanged } = changed
  settleRuns(old, oldChanged, nextChanged)
  settleRuns(next, nextChanged, oldChanged)
  const hunks: Array<Hunk> = []
  let oldAt = 0
  let nextAt = 0
  while (oldAt < old.length || nextAt < next.length) {
    const from = oldAt
    const sideFrom = nextAt
    while (oldChanged[oldAt] === 1) oldAt += 1
    while (nextChanged[nextAt] === 1) nextAt += 1
    if (oldAt > from || nextAt > sideFrom)
      hunks.push({ from, to: oldAt, sideFrom, sideTo: nextAt })
    else {
      oldAt += 1
      nextAt += 1
    }
  }
  return hunks
}

function sideLines(
  lines: ReadonlyArray<string>,
  hunks: ReadonlyArray<Hunk>,
  range: Range,
) {
  const first = hunks[0]!
  const last = hunks[hunks.length - 1]!
  return lines.slice(
    first.sideFrom - (first.from - range.from),
    last.sideTo + (range.to - last.to),
  )
}

function shownRange(range: Range) {
  return range.to <= range.from + 1
    ? `line ${range.from + 1}`
    : `lines ${range.from + 1} to ${range.to}`
}

function mergedLines(input: {
  readonly base: ReadonlyArray<string>
  readonly ours: ReadonlyArray<string>
  readonly theirs: ReadonlyArray<string>
  readonly ourHunks: ReadonlyArray<Hunk>
  readonly theirHunks: ReadonlyArray<Hunk>
}) {
  const merged: Array<string> = []
  const clashes: Array<Range> = []
  let copied = 0
  let ourAt = 0
  let theirAt = 0
  for (;;) {
    const ourNext = input.ourHunks[ourAt]
    const theirNext = input.theirHunks[theirAt]
    if (ourNext === undefined && theirNext === undefined) break
    const from = Math.min(
      ourNext?.from ?? FURTHEST,
      theirNext?.from ?? FURTHEST,
    )
    let to = from
    const ours: Array<Hunk> = []
    const theirs: Array<Hunk> = []
    for (;;) {
      const our = input.ourHunks[ourAt]
      const their = input.theirHunks[theirAt]
      if (our !== undefined && our.from <= to) {
        ours.push(our)
        to = Math.max(to, our.to)
        ourAt += 1
      } else if (their !== undefined && their.from <= to) {
        theirs.push(their)
        to = Math.max(to, their.to)
        theirAt += 1
      } else break
    }
    const range = { from, to }
    for (const line of input.base.slice(copied, from)) merged.push(line)
    const ourLines =
      ours.length === 0 ? null : sideLines(input.ours, ours, range)
    const theirLines =
      theirs.length === 0 ? null : sideLines(input.theirs, theirs, range)
    if (
      ourLines !== null &&
      theirLines !== null &&
      (ourLines.length !== theirLines.length ||
        ourLines.some((line, index) => line !== theirLines[index]))
    )
      clashes.push(range)
    for (const line of ourLines ?? theirLines ?? []) merged.push(line)
    copied = to
  }
  for (const line of input.base.slice(copied)) merged.push(line)
  return { merged, clashes }
}

export function mergeLines(sides: {
  readonly base: Uint8Array | null
  readonly ours: Uint8Array | null
  readonly theirs: Uint8Array | null
}): LineMergeOutcome {
  const { base, ours, theirs } = sides
  if (sameBytes(ours, theirs) || sameBytes(theirs, base))
    return { kind: "merged", bytes: ours }
  if (sameBytes(ours, base)) return { kind: "merged", bytes: theirs }
  if (ours === null || theirs === null)
    return {
      kind: "clash",
      reason: "one side removed it, the other changed it",
    }
  if (base === null)
    return { kind: "clash", reason: "both sides added it, with other text" }
  const all = [base, ours, theirs]
  if (all.some((bytes) => bytes.byteLength > LINE_MERGE_BYTES_MAX))
    return TOO_LARGE
  if (all.some(isBinary)) return { kind: "clash", reason: "it is not text" }
  const baseLines = linesOf(base)
  const ourLines = linesOf(ours)
  const theirLines = linesOf(theirs)
  if (
    [baseLines, ourLines, theirLines].some((lines) => lines.length > LINES_MAX)
  )
    return TOO_LARGE
  const [baseNumbers, ourNumbers, theirNumbers] = numbered([
    baseLines,
    ourLines,
    theirLines,
  ])
  if (
    baseNumbers === undefined ||
    ourNumbers === undefined ||
    theirNumbers === undefined
  )
    return { kind: "clash", reason: "its lines could not be read" }
  const budget = { left: COMPARISONS_MAX }
  const ourHunks = hunksBetween(baseNumbers, ourNumbers, budget)
  const theirHunks = hunksBetween(baseNumbers, theirNumbers, budget)
  if (ourHunks === null || theirHunks === null)
    return {
      kind: "clash",
      reason: "too much of it changed to merge it line by line",
    }
  const { clashes, merged } = mergedLines({
    base: baseLines,
    ours: ourLines,
    theirs: theirLines,
    ourHunks,
    theirHunks,
  })
  return clashes.length > 0
    ? {
        kind: "clash",
        reason: `both sides changed ${clashes.map(shownRange).join(", ")}`,
      }
    : { kind: "merged", bytes: Buffer.from(merged.join(""), "latin1") }
}

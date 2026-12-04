type BlockLayout = {
  readonly ecPerBlock: number
  readonly groups: ReadonlyArray<readonly [count: number, dataLength: number]>
}

const MEDIUM_LAYOUTS: ReadonlyArray<BlockLayout> = [
  { ecPerBlock: 10, groups: [[1, 16]] },
  { ecPerBlock: 16, groups: [[1, 28]] },
  { ecPerBlock: 26, groups: [[1, 44]] },
  { ecPerBlock: 18, groups: [[2, 32]] },
  { ecPerBlock: 24, groups: [[2, 43]] },
  { ecPerBlock: 16, groups: [[4, 27]] },
  { ecPerBlock: 18, groups: [[4, 31]] },
  {
    ecPerBlock: 22,
    groups: [
      [2, 38],
      [2, 39],
    ],
  },
  {
    ecPerBlock: 22,
    groups: [
      [3, 36],
      [2, 37],
    ],
  },
  {
    ecPerBlock: 26,
    groups: [
      [4, 43],
      [1, 44],
    ],
  },
  {
    ecPerBlock: 30,
    groups: [
      [1, 50],
      [4, 51],
    ],
  },
  {
    ecPerBlock: 22,
    groups: [
      [6, 36],
      [2, 37],
    ],
  },
  {
    ecPerBlock: 22,
    groups: [
      [8, 37],
      [1, 38],
    ],
  },
  {
    ecPerBlock: 24,
    groups: [
      [4, 40],
      [5, 41],
    ],
  },
  {
    ecPerBlock: 24,
    groups: [
      [5, 41],
      [5, 42],
    ],
  },
  {
    ecPerBlock: 28,
    groups: [
      [7, 45],
      [3, 46],
    ],
  },
  {
    ecPerBlock: 28,
    groups: [
      [10, 46],
      [1, 47],
    ],
  },
  {
    ecPerBlock: 26,
    groups: [
      [9, 43],
      [4, 44],
    ],
  },
  {
    ecPerBlock: 26,
    groups: [
      [3, 44],
      [11, 45],
    ],
  },
  {
    ecPerBlock: 26,
    groups: [
      [3, 41],
      [13, 42],
    ],
  },
]

const ALIGNMENT_CENTERS: ReadonlyArray<ReadonlyArray<number>> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
]

const MEDIUM_FORMAT_BITS = 0

const gfMultiply = (left: number, right: number): number => {
  let product = 0
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d)
    product ^= ((right >>> bit) & 1) * left
  }
  return product
}

const reedSolomonDivisor = (degree: number): ReadonlyArray<number> => {
  const divisor = Array.from({ length: degree }, () => 0)
  divisor[degree - 1] = 1
  let root = 1
  for (let step = 0; step < degree; step += 1) {
    for (let index = 0; index < degree; index += 1) {
      divisor[index] = gfMultiply(divisor[index] ?? 0, root)
      if (index + 1 < degree)
        divisor[index] = (divisor[index] ?? 0) ^ (divisor[index + 1] ?? 0)
    }
    root = gfMultiply(root, 0x02)
  }
  return divisor
}

const reedSolomonRemainder = (
  data: ReadonlyArray<number>,
  divisor: ReadonlyArray<number>,
): ReadonlyArray<number> => {
  const remainder = divisor.map(() => 0)
  for (const value of data) {
    const factor = value ^ (remainder.shift() ?? 0)
    remainder.push(0)
    divisor.forEach((coefficient, index) => {
      remainder[index] =
        (remainder[index] ?? 0) ^ gfMultiply(coefficient, factor)
    })
  }
  return remainder
}

const dataCapacity = (layout: BlockLayout) =>
  layout.groups.reduce((total, [count, length]) => total + count * length, 0)

const countBitsFor = (version: number) => (version <= 9 ? 8 : 16)

const encodeData = (
  bytes: Uint8Array,
  version: number,
  layout: BlockLayout,
): ReadonlyArray<number> => {
  const bits: Array<number> = []
  const append = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit -= 1)
      bits.push((value >>> bit) & 1)
  }
  append(0b0100, 4)
  append(bytes.length, countBitsFor(version))
  for (const byte of bytes) append(byte, 8)
  const capacityBits = dataCapacity(layout) * 8
  append(0, Math.min(4, capacityBits - bits.length))
  append(0, (8 - (bits.length % 8)) % 8)
  const codewords: Array<number> = []
  for (let offset = 0; offset < bits.length; offset += 8)
    codewords.push(
      bits
        .slice(offset, offset + 8)
        .reduce((byte, bit) => (byte << 1) | bit, 0),
    )
  for (let pad = 0; codewords.length < dataCapacity(layout); pad += 1)
    codewords.push(pad % 2 === 0 ? 0xec : 0x11)
  const divisor = reedSolomonDivisor(layout.ecPerBlock)
  const blocks: Array<{
    readonly data: ReadonlyArray<number>
    readonly ec: ReadonlyArray<number>
  }> = []
  let cursor = 0
  for (const [count, length] of layout.groups)
    for (let block = 0; block < count; block += 1) {
      const data = codewords.slice(cursor, cursor + length)
      cursor += length
      blocks.push({ data, ec: reedSolomonRemainder(data, divisor) })
    }
  const longest = Math.max(...blocks.map((block) => block.data.length))
  const interleaved: Array<number> = []
  for (let index = 0; index < longest; index += 1)
    for (const block of blocks) {
      const value = block.data[index]
      if (value !== undefined) interleaved.push(value)
    }
  for (let index = 0; index < layout.ecPerBlock; index += 1)
    for (const block of blocks) interleaved.push(block.ec[index] ?? 0)
  return interleaved
}

class QrGrid {
  readonly modules: Array<Array<boolean>>
  readonly reserved: Array<Array<boolean>>

  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => false),
    )
    this.reserved = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => false),
    )
  }

  setFunction(column: number, row: number, dark: boolean) {
    const modules = this.modules[row]
    const reserved = this.reserved[row]
    if (modules === undefined || reserved === undefined) return
    modules[column] = dark
    reserved[column] = true
  }

  isReserved(column: number, row: number) {
    return this.reserved[row]?.[column] === true
  }

  isDark(column: number, row: number) {
    return this.modules[row]?.[column] === true
  }

  flip(column: number, row: number) {
    const modules = this.modules[row]
    if (modules !== undefined) modules[column] = !modules[column]
  }

  set(column: number, row: number, dark: boolean) {
    const modules = this.modules[row]
    if (modules !== undefined) modules[column] = dark
  }
}

const drawFinder = (grid: QrGrid, centerColumn: number, centerRow: number) => {
  for (let dy = -4; dy <= 4; dy += 1)
    for (let dx = -4; dx <= 4; dx += 1) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy))
      const column = centerColumn + dx
      const row = centerRow + dy
      if (column >= 0 && column < grid.size && row >= 0 && row < grid.size)
        grid.setFunction(column, row, distance !== 2 && distance !== 4)
    }
}

const drawAlignment = (
  grid: QrGrid,
  centerColumn: number,
  centerRow: number,
) => {
  for (let dy = -2; dy <= 2; dy += 1)
    for (let dx = -2; dx <= 2; dx += 1)
      grid.setFunction(
        centerColumn + dx,
        centerRow + dy,
        Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
      )
}

const formatBits = (mask: number) => {
  const data = (MEDIUM_FORMAT_BITS << 3) | mask
  let remainder = data
  for (let step = 0; step < 10; step += 1)
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
  return ((data << 10) | remainder) ^ 0x5412
}

const bitAt = (value: number, index: number) => ((value >>> index) & 1) !== 0

const drawFormat = (grid: QrGrid, mask: number) => {
  const bits = formatBits(mask)
  const size = grid.size
  for (let index = 0; index <= 5; index += 1)
    grid.setFunction(8, index, bitAt(bits, index))
  grid.setFunction(8, 7, bitAt(bits, 6))
  grid.setFunction(8, 8, bitAt(bits, 7))
  grid.setFunction(7, 8, bitAt(bits, 8))
  for (let index = 9; index < 15; index += 1)
    grid.setFunction(14 - index, 8, bitAt(bits, index))
  for (let index = 0; index < 8; index += 1)
    grid.setFunction(size - 1 - index, 8, bitAt(bits, index))
  for (let index = 8; index < 15; index += 1)
    grid.setFunction(8, size - 15 + index, bitAt(bits, index))
  grid.setFunction(8, size - 8, true)
}

const drawVersion = (grid: QrGrid, version: number) => {
  if (version < 7) return
  let remainder = version
  for (let step = 0; step < 12; step += 1)
    remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
  const bits = (version << 12) | remainder
  for (let index = 0; index < 18; index += 1) {
    const dark = bitAt(bits, index)
    const far = grid.size - 11 + (index % 3)
    const near = Math.floor(index / 3)
    grid.setFunction(far, near, dark)
    grid.setFunction(near, far, dark)
  }
}

const drawFunctionPatterns = (grid: QrGrid, version: number) => {
  for (let index = 0; index < grid.size; index += 1) {
    grid.setFunction(6, index, index % 2 === 0)
    grid.setFunction(index, 6, index % 2 === 0)
  }
  drawFinder(grid, 3, 3)
  drawFinder(grid, grid.size - 4, 3)
  drawFinder(grid, 3, grid.size - 4)
  const centers = ALIGNMENT_CENTERS[version - 1] ?? []
  const last = centers.length - 1
  centers.forEach((row, rowIndex) =>
    centers.forEach((column, columnIndex) => {
      const corner =
        (rowIndex === 0 && columnIndex === 0) ||
        (rowIndex === 0 && columnIndex === last) ||
        (rowIndex === last && columnIndex === 0)
      if (!corner) drawAlignment(grid, column, row)
    }),
  )
  drawFormat(grid, 0)
  drawVersion(grid, version)
}

const drawCodewords = (grid: QrGrid, codewords: ReadonlyArray<number>) => {
  const totalBits = codewords.length * 8
  let index = 0
  for (let right = grid.size - 1; right >= 1; right -= right === 8 ? 3 : 2) {
    const upward = ((right + 1) & 2) === 0
    for (let step = 0; step < grid.size; step += 1)
      for (let offset = 0; offset < 2; offset += 1) {
        const column = right - offset
        const row = upward ? grid.size - 1 - step : step
        if (grid.isReserved(column, row)) continue
        const dark =
          index < totalBits &&
          bitAt(codewords[index >>> 3] ?? 0, 7 - (index & 7))
        grid.set(column, row, dark)
        index += 1
      }
  }
}

const maskApplies = (mask: number, column: number, row: number) => {
  switch (mask) {
    case 0:
      return (column + row) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return column % 3 === 0
    case 3:
      return (column + row) % 3 === 0
    case 4:
      return (Math.floor(column / 3) + Math.floor(row / 2)) % 2 === 0
    case 5:
      return ((column * row) % 2) + ((column * row) % 3) === 0
    case 6:
      return (((column * row) % 2) + ((column * row) % 3)) % 2 === 0
    default:
      return (((column + row) % 2) + ((column * row) % 3)) % 2 === 0
  }
}

const applyMask = (grid: QrGrid, mask: number) => {
  for (let row = 0; row < grid.size; row += 1)
    for (let column = 0; column < grid.size; column += 1)
      if (!grid.isReserved(column, row) && maskApplies(mask, column, row))
        grid.flip(column, row)
}

const runPenalty = (line: ReadonlyArray<boolean>) => {
  let penalty = 0
  let run = 1
  for (let index = 1; index <= line.length; index += 1) {
    if (index < line.length && line[index] === line[index - 1]) {
      run += 1
      continue
    }
    if (run >= 5) penalty += run - 2
    run = 1
  }
  return penalty
}

const penaltyOf = (grid: QrGrid) => {
  let penalty = 0
  let dark = 0
  for (let row = 0; row < grid.size; row += 1) {
    penalty += runPenalty(grid.modules[row] ?? [])
    penalty += runPenalty(grid.modules.map((modules) => modules[row] === true))
    for (let column = 0; column < grid.size; column += 1) {
      if (grid.isDark(column, row)) dark += 1
      if (row + 1 < grid.size && column + 1 < grid.size) {
        const color = grid.isDark(column, row)
        if (
          grid.isDark(column + 1, row) === color &&
          grid.isDark(column, row + 1) === color &&
          grid.isDark(column + 1, row + 1) === color
        )
          penalty += 3
      }
    }
  }
  const total = grid.size * grid.size
  return penalty + Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10
}

type QrMatrix = ReadonlyArray<ReadonlyArray<boolean>>

export const encodeQrMatrix = (text: string): QrMatrix | undefined => {
  const bytes = new TextEncoder().encode(text)
  const versionIndex = MEDIUM_LAYOUTS.findIndex(
    (layout, index) =>
      4 + countBitsFor(index + 1) + bytes.length * 8 <=
      dataCapacity(layout) * 8,
  )
  const layout = MEDIUM_LAYOUTS[versionIndex]
  if (layout === undefined) return undefined
  const version = versionIndex + 1
  const grid = new QrGrid(17 + version * 4)
  drawFunctionPatterns(grid, version)
  drawCodewords(grid, encodeData(bytes, version, layout))
  let bestMask = 0
  let bestPenalty = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask += 1) {
    applyMask(grid, mask)
    drawFormat(grid, mask)
    const penalty = penaltyOf(grid)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = mask
    }
    applyMask(grid, mask)
  }
  applyMask(grid, bestMask)
  drawFormat(grid, bestMask)
  return grid.modules
}

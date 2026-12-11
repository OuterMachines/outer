export function responseContainsCredential(input: {
  readonly body: Uint8Array
  readonly headers: Readonly<Record<string, string>>
  readonly credentials: ReadonlyArray<string>
}): boolean {
  const body = Buffer.from(input.body)
  const headers = Object.entries(input.headers).flat()
  return input.credentials.some((value) => {
    if (value.length === 0) return false
    return (
      body.includes(Buffer.from(value)) ||
      headers.some((header) => header.includes(value))
    )
  })
}

export type ReflectionFilter = {
  readonly push: (chunk: Buffer) => Buffer | null
  readonly flush: () => Buffer | null
}

export function reflectionFilter(
  secrets: ReadonlyArray<string>,
): ReflectionFilter {
  const needles = secrets
    .filter((secret) => secret.length > 0)
    .map((secret) => Buffer.from(secret, "utf8"))
  const holdBytes = Math.max(0, ...needles.map((needle) => needle.length)) - 1
  let tail = Buffer.alloc(0)
  return {
    push: (chunk: Buffer) => {
      if (needles.length === 0) return chunk
      const window = Buffer.concat([tail, chunk])
      if (needles.some((needle) => window.includes(needle))) return null
      if (holdBytes <= 0) return window
      const safeLength = Math.max(0, window.length - holdBytes)
      const safe = window.subarray(0, safeLength)
      tail = window.subarray(safeLength)
      return safe
    },
    flush: () => {
      if (needles.length === 0) return Buffer.alloc(0)
      if (needles.some((needle) => tail.includes(needle))) return null
      const remaining = tail
      tail = Buffer.alloc(0)
      return remaining
    },
  }
}

export function reflectionScanner(secrets: ReadonlyArray<string>) {
  const needles = secrets
    .filter((secret) => secret.length > 0)
    .map((secret) => Buffer.from(secret, "utf8"))
  const overlap = Math.max(0, ...needles.map((needle) => needle.length))
  let tail = Buffer.alloc(0)
  return (chunk: Buffer) => {
    if (needles.length === 0) return false
    const window = Buffer.concat([tail, chunk])
    if (needles.some((needle) => window.includes(needle))) return true
    tail = window.subarray(Math.max(0, window.length - overlap + 1))
    return false
  }
}

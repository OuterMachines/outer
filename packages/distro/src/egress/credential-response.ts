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

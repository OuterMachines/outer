const REMOVED_SECRET = "[saved password removed]"

type SecretLogin = {
  readonly username: string
  readonly secret: string
}

function bytesOf(text: string) {
  return new TextEncoder().encode(text)
}

function base64Forms(bytes: Uint8Array) {
  const base64 = btoa(
    Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
  )
  const base64Url = base64.replaceAll("+", "-").replaceAll("/", "_")
  return [
    base64,
    base64.replace(/=+$/u, ""),
    base64Url,
    base64Url.replace(/=+$/u, ""),
  ]
}

function literalForms(login: SecretLogin) {
  const bytes = bytesOf(login.secret)
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
  return [
    ...new Set([
      login.secret,
      JSON.stringify(login.secret).slice(1, -1),
      ...base64Forms(bytes),
      hex,
      hex.toUpperCase(),
      ...base64Forms(bytesOf(`${login.username}:${login.secret}`)),
    ]),
  ]
    .filter((form) => form.length > 0)
    .sort((left, right) => right.length - left.length)
}

const SPACE = 0x20
const PLUS = 0x2b
const HEX_ESCAPE = /^%[0-9a-f]{2}$/iu

const folded = (byte: number) => (byte === SPACE ? PLUS : byte)

type DecodedText = {
  readonly units: ReadonlyArray<number>
  readonly starts: ReadonlyArray<number>
  readonly ends: ReadonlyArray<number>
}

function decodedUnits(text: string): DecodedText {
  const units: Array<number> = []
  const starts: Array<number> = []
  const ends: Array<number> = []
  let index = 0
  while (index < text.length) {
    const escape = text.slice(index, index + 3)
    if (HEX_ESCAPE.test(escape)) {
      units.push(folded(Number.parseInt(escape.slice(1), 16)))
      starts.push(index)
      ends.push(index + 3)
      index += 3
      continue
    }
    const character = String.fromCodePoint(text.codePointAt(index) ?? 0)
    for (const byte of bytesOf(character)) {
      units.push(folded(byte))
      starts.push(index)
      ends.push(index + character.length)
    }
    index += character.length
  }
  return { units, starts, ends }
}

function failureTable(pattern: ReadonlyArray<number>) {
  const table = Array.from(pattern, () => 0)
  let matched = 0
  for (let index = 1; index < pattern.length; index += 1) {
    while (matched > 0 && pattern[index] !== pattern[matched])
      matched = table[matched - 1] ?? 0
    if (pattern[index] === pattern[matched]) matched += 1
    table[index] = matched
  }
  return table
}

function urlEncodedMatches(text: string, secret: string) {
  const pattern = Array.from(bytesOf(secret), folded)
  const decoded = decodedUnits(text)
  const table = failureTable(pattern)
  const ranges: Array<readonly [number, number]> = []
  let matched = 0
  for (let index = 0; index < decoded.units.length; index += 1) {
    while (matched > 0 && decoded.units[index] !== pattern[matched])
      matched = table[matched - 1] ?? 0
    if (decoded.units[index] === pattern[matched]) matched += 1
    if (matched === pattern.length) {
      ranges.push([
        decoded.starts[index - pattern.length + 1] ?? 0,
        decoded.ends[index] ?? 0,
      ])
      matched = 0
    }
  }
  return ranges
}

function removeUrlEncoded(text: string, secret: string) {
  let scrubbed = ""
  let from = 0
  for (const [start, end] of urlEncodedMatches(text, secret)) {
    scrubbed += text.slice(from, start) + REMOVED_SECRET
    from = end
  }
  return scrubbed + text.slice(from)
}

export function scrubSecret(text: string, login: SecretLogin) {
  return removeUrlEncoded(
    literalForms(login).reduce(
      (scrubbed, form) => scrubbed.split(form).join(REMOVED_SECRET),
      text,
    ),
    login.secret,
  )
}

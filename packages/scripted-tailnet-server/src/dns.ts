import { isIP } from "node:net"

const ipv6Bytes = (address: string) => {
  const sides = address.split("::")
  const first = sides[0]?.split(":").filter(Boolean) ?? []
  const last = sides[1]?.split(":").filter(Boolean) ?? []
  const parts =
    sides.length === 1
      ? first
      : [
          ...first,
          ...Array.from({ length: 8 - first.length - last.length }, () => "0"),
          ...last,
        ]
  const result = Buffer.alloc(16)
  parts.forEach((part, index) =>
    result.writeUInt16BE(Number.parseInt(part, 16), index * 2),
  )
  return result
}

export const dnsReply = (
  hostname: string,
  queryType: string,
  addresses: ReadonlyArray<string>,
) => {
  const type = queryType === "AAAA" ? 28 : 1
  const name = Buffer.concat([
    ...hostname
      .replace(/\.$/u, "")
      .split(".")
      .map((label) =>
        Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]),
      ),
    Buffer.from([0]),
  ])
  const question = Buffer.alloc(4)
  question.writeUInt16BE(type, 0)
  question.writeUInt16BE(1, 2)
  const answers = addresses
    .filter((address) => isIP(address) === (type === 1 ? 4 : 6))
    .map((address) => {
      const data =
        type === 1
          ? Buffer.from(address.split(".").map(Number))
          : ipv6Bytes(address)
      const header = Buffer.alloc(12)
      header.writeUInt16BE(0xc00c, 0)
      header.writeUInt16BE(type, 2)
      header.writeUInt16BE(1, 4)
      header.writeUInt32BE(30, 6)
      header.writeUInt16BE(data.length, 10)
      return Buffer.concat([header, data])
    })
  const header = Buffer.alloc(12)
  header.writeUInt16BE(0x8180, 2)
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(answers.length, 6)
  return Buffer.concat([header, name, question, ...answers]).toString("base64")
}

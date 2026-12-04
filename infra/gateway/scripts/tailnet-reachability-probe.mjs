#!/usr/bin/env bun

import { spawnSync } from "node:child_process"
import net from "node:net"

function parseArgs(argv) {
  const parsed = {
    magicDns: "",
    publicIp: "",
    httpsPort: 443,
    gatewayPort: 4040,
    timeoutMs: 1500,
    insecure: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--magicdns") {
      parsed.magicDns = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--magicdns=")) {
      parsed.magicDns = arg.slice("--magicdns=".length)
      continue
    }
    if (arg === "--public-ip") {
      parsed.publicIp = argv[index + 1] ?? ""
      index += 1
      continue
    }
    if (arg?.startsWith("--public-ip=")) {
      parsed.publicIp = arg.slice("--public-ip=".length)
      continue
    }
    if (arg === "--https-port") {
      parsed.httpsPort = Number(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--https-port=")) {
      parsed.httpsPort = Number(arg.slice("--https-port=".length))
      continue
    }
    if (arg === "--gateway-port") {
      parsed.gatewayPort = Number(argv[index + 1] ?? "")
      index += 1
      continue
    }
    if (arg?.startsWith("--gateway-port=")) {
      parsed.gatewayPort = Number(arg.slice("--gateway-port=".length))
      continue
    }
    if (arg === "--insecure") {
      parsed.insecure = true
      continue
    }
    throw new Error(`Unexpected argument: ${arg}`)
  }

  if (!parsed.magicDns) throw new Error("--magicdns is required")
  if (!parsed.publicIp) throw new Error("--public-ip is required")
  for (const [name, value] of [
    ["--https-port", parsed.httpsPort],
    ["--gateway-port", parsed.gatewayPort],
  ]) {
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
      throw new Error(`${name} must be a TCP port`)
    }
  }
  return parsed
}

function curlReady(input) {
  const origin =
    input.httpsPort === 443
      ? `https://${input.magicDns}`
      : `https://${input.magicDns}:${input.httpsPort}`
  const args = [
    "--silent",
    "--show-error",
    "--fail",
    "--max-time",
    "20",
    "--retry",
    "6",
    "--retry-delay",
    "2",
  ]
  if (input.insecure) args.push("--insecure")
  args.push(`${origin}/gateway/ready`)
  const result = spawnSync("curl", args, { encoding: "utf8", stdio: "pipe" })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `MagicDNS readiness probe failed for ${origin}/gateway/ready\n${[
        result.stdout,
        result.stderr,
      ]
        .filter(Boolean)
        .join("\n")}`,
    )
  }
}

function canConnect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    socket.setTimeout(timeoutMs)
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("timeout", () => {
      socket.destroy()
      resolve(false)
    })
    socket.once("error", () => {
      resolve(false)
    })
  })
}

async function assertPublicPortClosed(input) {
  if (await canConnect(input.publicIp, input.port, input.timeoutMs)) {
    throw new Error(
      `Public ${input.publicIp}:${input.port} accepted a TCP connection; D1-private computers must expose ingress only on the tailnet.`,
    )
  }
}

const args = parseArgs(process.argv.slice(2))
curlReady(args)
await assertPublicPortClosed({
  publicIp: args.publicIp,
  port: args.httpsPort,
  timeoutMs: args.timeoutMs,
})
await assertPublicPortClosed({
  publicIp: args.publicIp,
  port: args.gatewayPort,
  timeoutMs: args.timeoutMs,
})
console.log(
  `Tailnet probe passed: https://${args.magicDns}/gateway/ready is reachable, public ${args.publicIp}:${args.httpsPort}/${args.gatewayPort} refuse connections.`,
)

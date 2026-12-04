export type WaitedHost = {
  readonly computerId: string
  readonly placeId: string
  readonly state: "offline" | "full" | "setup"
  readonly note?: string
}

type NamedWaitedHost = WaitedHost & {
  readonly environmentName: string
  readonly computerName: string
}

export function hostWaitStatement(input: {
  readonly hosts: ReadonlyArray<NamedWaitedHost>
  readonly localComputerId: string
}) {
  const parts = input.hosts.map(
    (host) =>
      `${
        host.state === "full"
          ? `for room in ${host.environmentName} on ${host.computerName}`
          : host.computerId === input.localComputerId || host.state === "setup"
            ? `for ${host.environmentName} on ${host.computerName}`
            : `on ${host.computerName}`
      }${host.note === undefined ? "" : `: ${host.note}`}`,
  )
  return `Waiting ${[...new Set(parts)].join(", or ")}`
}

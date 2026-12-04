export const OUTER_GATEWAY_DEFAULT_PORT = 4040

export const loopbackHost = (host: string) =>
  host === "localhost" ||
  host === "[::1]" ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(host)

export const tailscaleHost = (host: string) => {
  const [first, second, ...rest] =
    /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u
      .exec(host)
      ?.slice(1)
      .map(Number) ?? []
  return (
    (first === 100 &&
      second !== undefined &&
      second >= 64 &&
      second <= 127 &&
      rest.every((octet) => octet <= 255)) ||
    /^(?:[a-z0-9-]+\.)+ts\.net$/u.test(host)
  )
}

export const plainHttpAllowedHost = (host: string) =>
  loopbackHost(host.toLowerCase()) || tailscaleHost(host.toLowerCase())

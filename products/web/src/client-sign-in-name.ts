const BROWSERS = [
  ["Edg/", "Edge"],
  ["OPR/", "Opera"],
  ["Firefox/", "Firefox"],
  ["Chrome/", "Chrome"],
  ["Safari/", "Safari"],
] as const

const SYSTEMS = [
  ["iPhone", "iPhone"],
  ["iPad", "iPad"],
  ["Android", "Android"],
  ["CrOS", "ChromeOS"],
  ["Mac OS X", "macOS"],
  ["Windows", "Windows"],
  ["Linux", "Linux"],
] as const

const markedIn = (
  agent: string,
  marks: ReadonlyArray<readonly [string, string]>,
) => marks.find(([mark]) => agent.includes(mark))?.[1]

export const webSignInName = () => {
  const agent = globalThis.navigator.userAgent
  const client =
    document.documentElement.getAttribute("data-outer-platform") === "desktop"
      ? "Outer app"
      : (markedIn(agent, BROWSERS) ?? "Web browser")
  const system = markedIn(agent, SYSTEMS)
  return system === undefined ? client : `${client} on ${system}`
}

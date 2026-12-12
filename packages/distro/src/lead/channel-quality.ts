import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import type { Traffic } from "#outer/lead/channel-traffic"

export type RouteDecision = {
  peer: string
  at: number
  route: string
  reason: string
}
export type LinkQuality = {
  rttMs: number | null
  goodputBps: number | null
  queuedBytes: number
}
type Sample = LinkQuality & {
  at: number
  failures: number
  queueMs: number
  jitterMs: number
  revision: number
}
type Peer = {
  owner: string
  history: RouteDecision[]
  samples: Map<string, Sample>
  touched: number
  probe: boolean
}
const ttl = 15 * 60_000
const fresh = 60_000
const blend = (before: number | null, value: number) =>
  before === null ? value : Math.round((3 * before + value) / 4)
const cold = (path: string) =>
  path === "local" ? 4 : path === "lead" ? 180 : 75

export const makeChannelQuality = (adaptive: boolean) => {
  const peers = new Map<string, Peer>()
  const extent = 1024
  const peerOf = (owner: LeadOwner, peer: string, now: number) => {
    const name = leadOwnerId(owner)
    const key = name + "|" + peer
    const row = peers.get(key)
    if (row && now - row.touched < ttl) {
      row.touched = now
      return row
    }
    if (peers.size >= extent) {
      for (const [k, p] of peers) if (now - p.touched >= ttl) peers.delete(k)
      const oldest = peers.keys().next().value
      if (oldest && peers.size >= extent) peers.delete(oldest)
    }
    const created: Peer = {
      owner: name,
      history: [],
      samples: new Map(),
      touched: now,
      probe: false,
    }
    peers.set(key, created)
    return created
  }
  const path = (
    owner: LeadOwner,
    peer: string,
    route: string,
    revision: number,
    now: number,
  ) => {
    const samples = peerOf(owner, peer, now).samples
    const current = samples.get(route)
    if (current && now - current.at < fresh && current.revision === revision)
      return current
    const sample: Sample = {
      at: now,
      revision,
      rttMs: null,
      jitterMs: 0,
      queueMs: 0,
      goodputBps: null,
      queuedBytes: 0,
      failures: 0,
    }
    samples.set(route, sample)
    return sample
  }
  const score = (
    owner: LeadOwner,
    peer: string,
    route: string,
    revision: number,
    now: number,
    traffic: Traffic,
    remaining?: number,
    probeMs?: number,
  ) => {
    if (!adaptive) return cold(route)
    const sample = path(owner, peer, route, revision, now)
    const overhead =
      (probeMs ?? sample.rttMs ?? cold(route)) +
      sample.queueMs +
      2 * sample.jitterMs +
      (probeMs === undefined ? 150 * sample.failures : 0)
    if (traffic === "interactive" || traffic === "control") return overhead
    const size = remaining ?? 2 * 1024 * 1024
    return (
      overhead +
      (sample.goodputBps
        ? ((size + sample.queuedBytes) * 1000) / sample.goodputBps
        : route === "local"
          ? 40
          : route === "lead"
            ? 400
            : 180)
    )
  }
  return {
    score,
    relayImproves(
      owner: LeadOwner,
      peer: string,
      route: string,
      revision: number,
      now: number,
      traffic: Traffic,
    ) {
      if (!adaptive) return false
      const relay = path(owner, peer, "lead", revision, now)
      if (relay.failures || relay.rttMs === null || now - relay.at > 15_000)
        return false
      if (
        (traffic === "bulk" || traffic === "background") &&
        relay.goodputBps === null
      )
        return false
      return (
        score(owner, peer, "lead", revision, now, traffic) +
          2 * relay.rttMs +
          10 <=
        0.8 * score(owner, peer, route, revision, now, traffic)
      )
    },
    startProbe(owner: LeadOwner, peer: string, now: number) {
      const p = peerOf(owner, peer, now)
      if (p.probe) return undefined
      p.probe = true
      return () => {
        p.probe = false
      }
    },
    failure(
      owner: LeadOwner,
      peer: string,
      route: string,
      revision: number,
      now: number,
    ) {
      const sample = path(owner, peer, route, revision, now)
      sample.at = now
      sample.failures = Math.min(5, sample.failures + 1)
    },
    record(
      owner: LeadOwner,
      peer: string,
      route: string,
      revision: number,
      now: number,
      s: LinkQuality & { queueMs: number; jitterMs: number },
    ) {
      const sample = path(owner, peer, route, revision, now)
      sample.at = now
      sample.failures = 0
      sample.queueMs = s.queueMs
      sample.queuedBytes = s.queuedBytes
      sample.jitterMs = s.jitterMs
      if (s.rttMs !== null) sample.rttMs = blend(sample.rttMs, s.rttMs)
      if (s.goodputBps !== null && s.goodputBps >= 65536)
        sample.goodputBps = blend(sample.goodputBps, s.goodputBps)
    },
    note(
      owner: LeadOwner,
      peer: string,
      route: string,
      reason: string,
      at: number,
    ) {
      const history = peerOf(owner, peer, at).history
      const last = history.at(-1)
      if (
        last &&
        last.route === route &&
        last.reason === reason &&
        at - last.at < 2_000
      )
        return
      history.push({ peer, at, route, reason })
      if (history.length > 32) history.shift()
    },
    decisions(owner: LeadOwner, now: number) {
      const result: RouteDecision[] = []
      for (const p of peers.values())
        if (p.owner === leadOwnerId(owner))
          for (const d of p.history) if (now - d.at < ttl) result.push(d)
      return result.sort((a, b) => b.at - a.at)
    },
    quality(
      owner: LeadOwner,
      computer: string,
      revision: number,
      now: number,
    ): LinkQuality | undefined {
      const p = peers.get(leadOwnerId(owner) + "|" + computer)
      if (!p) return undefined
      const s = [...p.samples.values()]
        .filter(
          (x) =>
            x.revision === revision &&
            now - x.at < fresh &&
            (x.rttMs !== null || x.goodputBps !== null),
        )
        .sort((a, b) => b.at - a.at)[0]
      return (
        s && {
          rttMs: s.rttMs,
          goodputBps: s.goodputBps,
          queuedBytes: s.queuedBytes,
        }
      )
    },
  }
}
export type ChannelQuality = ReturnType<typeof makeChannelQuality>

import { FLEET_FACT_SYNC_MAX_BATCH_FACTS } from "@outer/gate/contracts/fleet-fact"

const PEER_ADMISSION_HOLD_MILLIS = 400
const PEER_ADMISSION_FIRST_FACTS = 32
const PEER_ADMISSION_LEAST_MEASURED_FACTS = 8

export type PeerAdmissionPace = {
  readonly facts: () => number
  readonly admitted: (facts: number, millis: number) => void
  readonly cut: () => void
}

export const PEER_FETCH_HOLD_MILLIS = 1_000

export function makePeerAdmissionPace(
  holdMillis: number = PEER_ADMISSION_HOLD_MILLIS,
): PeerAdmissionPace {
  let facts = PEER_ADMISSION_FIRST_FACTS
  return {
    facts: () => facts,
    admitted: (count, millis) => {
      if (count < 1) return
      const fitting = Math.max(
        1,
        Math.floor((count * holdMillis) / Math.max(millis, 1)),
      )
      if (millis > holdMillis)
        facts = Math.min(
          facts,
          Math.max(fitting, PEER_ADMISSION_LEAST_MEASURED_FACTS),
        )
      else if (count >= facts)
        facts = Math.min(fitting, facts * 2, FLEET_FACT_SYNC_MAX_BATCH_FACTS)
    },
    cut: () => {
      facts = Math.max(1, Math.floor(facts / 2))
    },
  }
}

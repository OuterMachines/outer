export const PAIRING_SETTLES_WITHIN_MILLIS = 120_000

export const pairingSettling = (createdAt: string, now: number) =>
  now - Date.parse(createdAt) < PAIRING_SETTLES_WITHIN_MILLIS

import { Icon } from "#components/icon/icon"
import { useState } from "react"
import * as stylex from "@stylexjs/stylex"
import { styles } from "#components/attachment/location-attachment.stylex"
import { messageForegroundColor } from "@outer/design-contract"

export interface LocationPresentation {
  readonly latitude: number
  readonly longitude: number
  readonly accuracyMeters: number
  readonly capturedAt: string
}

function locationMapTiles(location: LocationPresentation) {
  if (Math.abs(location.latitude) > 85.05112878) return []
  const zoom = 16
  const count = 2 ** zoom
  const latitudeRadians = (location.latitude * Math.PI) / 180
  const x = ((location.longitude + 180) / 360) * count * 256
  const y =
    ((1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2) * count * 256
  const left = x - 136
  const top = y - 72
  const tiles = []
  for (
    let row = Math.floor(top / 256);
    row <= Math.floor((top + 143) / 256);
    row += 1
  ) {
    if (row < 0 || row >= count) continue
    for (
      let column = Math.floor(left / 256);
      column <= Math.floor((left + 271) / 256);
      column += 1
    ) {
      const wrappedColumn = ((column % count) + count) % count
      tiles.push({
        url: `https://tile.openstreetmap.org/${zoom}/${wrappedColumn}/${row}.png`,
        left: column * 256 - left,
        top: row * 256 - top,
      })
    }
  }
  return tiles
}

export function LocationAttachment({
  location,
  outgoingColor,
}: {
  readonly location: LocationPresentation
  readonly outgoingColor?: string
}) {
  const [mapFailed, setMapFailed] = useState(false)
  const coordinates = `${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)}`
  const mapUrl = `https://maps.apple.com/?ll=${location.latitude},${location.longitude}&q=Shared%20location`
  const tiles = locationMapTiles(location)
  return (
    <div
      {...stylex.props(
        styles.card,
        outgoingColor !== undefined &&
          styles.outgoing(outgoingColor, messageForegroundColor(outgoingColor)),
      )}
      aria-label="Shared current location"
    >
      <div {...stylex.props(styles.map)}>
        <a
          {...stylex.props(styles.mapLink)}
          href={mapUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open location map"
        >
          {mapFailed
            ? null
            : tiles.map((tile) => (
                <img
                  key={tile.url}
                  {...stylex.props(styles.tile(tile.left, tile.top))}
                  src={tile.url}
                  alt=""
                  loading="lazy"
                  referrerPolicy="strict-origin-when-cross-origin"
                  onError={() => setMapFailed(true)}
                />
              ))}
          <span {...stylex.props(styles.pin)}>
            <Icon name="location" size={24} tone="inherit" />
          </span>
          {mapFailed || tiles.length === 0 ? (
            <span {...stylex.props(styles.unavailable)}>
              Map preview unavailable
            </span>
          ) : null}
        </a>
        <a
          {...stylex.props(styles.attribution)}
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noopener noreferrer"
        >
          © OpenStreetMap
        </a>
      </div>
      <a
        {...stylex.props(styles.details)}
        href={mapUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Open shared location in Maps"
      >
        <strong>Current location</strong>
        <span>
          {coordinates} · ±{Math.ceil(location.accuracyMeters)} m
        </span>
        <time dateTime={location.capturedAt}>
          Captured {new Date(location.capturedAt).toLocaleString()}
        </time>
        <span>Open in Maps ↗</span>
      </a>
    </div>
  )
}

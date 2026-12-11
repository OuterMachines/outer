import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  NetworkOptionsGroup,
  type NetworkOptionsGroupChange,
  type NetworkOptionsGroupState,
} from "@outer/ui-react"
import { useState } from "react"

import { usePluginImages } from "#internal/plugin-images"
import {
  NetworkOptionChangeAction,
  type NetworkOptionChange,
  NetworkOptionsResource,
} from "#network-options-data"

const changeOf = (change: NetworkOptionsGroupChange): NetworkOptionChange =>
  change.kind === "switch"
    ? { on: change.on }
    : change.kind === "settings"
      ? { settings: change.settings }
      : { action: change.action }

export const openNetworkOptionLink = (url: string) => {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
  window.open(parsed.toString(), "_blank", "noopener,noreferrer")
}

const NETWORK_OPTION_FIELD = "network-option-"

export const networkOptionField = (optionId: string) =>
  `${NETWORK_OPTION_FIELD}${optionId}`

export const highlightedNetworkOption = (field: string | undefined) =>
  field?.startsWith(NETWORK_OPTION_FIELD)
    ? field.slice(NETWORK_OPTION_FIELD.length)
    : undefined

export const NetworkOptionsSection = ({
  computerId,
  here,
  highlighted,
}: {
  readonly computerId: string
  readonly here: boolean
  readonly highlighted: string | undefined
}) => {
  const state = useResource(NetworkOptionsResource, { version: 1, computerId })
  const change = useAction(NetworkOptionChangeAction)
  const images = usePluginImages()
  const [seen, setSeen] = useState<unknown>(change.state.latest)
  const latest = change.state.latest
  const busy = change.state.active.length > 0 || change.state.queued.length > 0
  const error =
    latest !== seen && latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined
  const view: NetworkOptionsGroupState =
    state.status === "ready" || state.status === "refreshing"
      ? state.value.kind === "view"
        ? {
            kind: "ready",
            computerName: state.value.view.computer.name,
            options: state.value.view.options.map((option) => ({
              id: option.optionId,
              label: option.label,
              image: images.get(option.optionId),
              summary: option.summary,
              on: option.on,
              locked: option.locked,
              state: option.state,
              message: option.message,
              link: option.link,
              renewBy: option.renewBy,
              addresses: option.addresses,
              settings: option.settings,
              actions: option.actions,
            })),
          }
        : { kind: "unavailable", message: state.value.message }
      : state.status === "failed"
        ? { kind: "unavailable", message: state.failure.message }
        : { kind: "loading" }
  return (
    <NetworkOptionsGroup
      key={computerId}
      label="Network"
      state={view}
      here={here}
      busy={busy}
      error={error}
      highlighted={highlighted}
      onChange={(next) => {
        setSeen(latest)
        change.execute({
          version: 1,
          computerId,
          optionId: next.optionId,
          change: changeOf(next),
        })
      }}
      onOpenLink={openNetworkOptionLink}
    />
  )
}

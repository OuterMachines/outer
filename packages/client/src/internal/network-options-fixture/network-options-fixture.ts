import type {
  NetworkOptionsView,
  NetworkOptionView,
} from "@outer/gate/contracts/network-option"
import type { Layer } from "effect"

import {
  type NetworkOptionsCommand,
  type NetworkOptionsResult,
  type OuterClientNetworkOptions,
  makeNetworkOptionsLayer,
} from "#network-options-data"

const PIN = "3f1c9a0b7d2e4f6a8c1b3d5e7f9a0b2c4d6e8f0a1b3c5d7e9f1a2b4c6d8e0f2a"
const DAY_MS = 24 * 60 * 60 * 1000

const NETWORK_SETTINGS: NetworkOptionView["settings"] = [
  {
    key: "port",
    label: "Port",
    description:
      "The port Outer listens on at each address. 0 uses the port Outer listens on at this computer.",
    type: "number",
    default: 0,
    value: 0,
  },
  {
    key: "tlsPort",
    label: "Encrypted port",
    description:
      "The port Outer listens on for encrypted connections at each address. 0 lets Outer choose one.",
    type: "number",
    default: 0,
    value: 0,
  },
]

const TAILNET_SETTINGS: NetworkOptionView["settings"] = [
  {
    key: "admit",
    label: "Who may connect",
    description: "Which devices on your tailnet reach Outer here.",
    type: "select",
    options: [
      { label: "Only my devices", value: "same-user" },
      { label: "Anyone my tailnet allows", value: "tailnet" },
    ],
    default: "same-user",
    value: "same-user",
  },
  {
    key: "deviceName",
    label: "Device name",
    type: "text",
    default: "",
    value: "macbook-pro-outer",
  },
]

const network = (
  host: string,
  overrides: Partial<NetworkOptionView> = {},
): NetworkOptionView => ({
  optionId: "network",
  label: "Network",
  summary:
    "Outer at every address this computer has: your local network, and your own Tailscale or Cloudflare WARP connection when it has one.",
  on: true,
  locked: null,
  state: "ready",
  message: null,
  link: null,
  renewBy: null,
  addresses: [
    {
      url: `http://${host}:4040`,
      label: `Local network ${host}`,
      encrypted: false,
      certificateSha256: null,
    },
    {
      url: `https://${host}:4443`,
      label: `Local network ${host}, encrypted`,
      encrypted: true,
      certificateSha256: PIN,
    },
  ],
  settings: NETWORK_SETTINGS,
  actions: [],
  ...overrides,
})

const tailnet = (overrides: Partial<NetworkOptionView>): NetworkOptionView => ({
  optionId: "tailscale",
  label: "Tailscale",
  summary:
    "Outer's own device on your tailnet, reached at an https address from anywhere you are signed in to Tailscale.",
  on: true,
  locked: null,
  state: "ready",
  message: null,
  link: null,
  renewBy: null,
  addresses: [],
  settings: TAILNET_SETTINGS,
  actions: [{ id: "sign-out", label: "Sign out" }],
  ...overrides,
})

const views = (now: number) =>
  new Map<string, NetworkOptionsResult>([
    [
      "this-mac",
      {
        kind: "view",
        view: {
          computer: { computerId: "this-mac", name: "MacBook Pro" },
          options: [
            network("192.168.1.20"),
            tailnet({
              state: "needs_you",
              message:
                "Sign in to Tailscale to put this computer's Outer on your tailnet. Outer waits until you do.",
              link: "https://login.tailscale.com/a/1a2b3c4d5e6f",
            }),
          ],
        },
      },
    ],
    [
      "studio",
      {
        kind: "view",
        view: {
          computer: { computerId: "studio", name: "Studio" },
          options: [
            network("192.168.1.31"),
            tailnet({
              renewBy: new Date(now + 5 * DAY_MS).toISOString(),
              addresses: [
                {
                  url: "https://studio-outer.tail1234.ts.net",
                  label: "Tailscale studio-outer.tail1234.ts.net",
                  encrypted: true,
                  certificateSha256: null,
                },
              ],
            }),
          ],
        },
      },
    ],
    [
      "cloud-runner",
      {
        kind: "view",
        view: {
          computer: { computerId: "cloud-runner", name: "Cloud Runner" },
          options: [
            network("10.0.4.12", {
              on: false,
              state: "off",
              locked:
                "Example Corp's policy does not allow the Network plugin.",
              addresses: [],
            }),
            tailnet({
              state: "failed",
              message:
                "Tailscale's helper exited with code 1. It starts again in 30 seconds.",
              renewBy: new Date(now - 3 * DAY_MS).toISOString(),
              actions: [],
            }),
          ],
        },
      },
    ],
    [
      "research-gpu",
      {
        kind: "refused",
        message: "This computer could not reach Research GPU.",
      },
    ],
  ])

const changed = (
  view: NetworkOptionsView,
  command: Extract<NetworkOptionsCommand, { readonly kind: "change" }>,
): NetworkOptionsView => ({
  ...view,
  options: view.options.map((option) => {
    if (option.optionId !== command.optionId) return option
    const on = command.change.on ?? option.on
    const settings = option.settings.map((setting) => ({
      ...setting,
      value: command.change.settings?.[setting.key] ?? setting.value,
    }))
    return on
      ? {
          ...option,
          on,
          settings,
          state: option.state === "off" ? "ready" : option.state,
        }
      : { ...option, on, settings, state: "off", addresses: [], link: null }
  }),
})

export const makeNetworkOptionsFixtureLayer =
  (): Layer.Layer<OuterClientNetworkOptions> => {
    const held = views(Date.now())
    return makeNetworkOptionsLayer(
      (command) =>
        new Promise((resolve) => {
          const current = held.get(command.computerId) ?? {
            kind: "refused",
            message: "That computer is not one of your computers.",
          }
          if (command.kind === "change" && current.kind === "view") {
            const next = {
              kind: "view" as const,
              view: changed(current.view, command),
            }
            held.set(command.computerId, next)
            setTimeout(() => resolve(next), 300)
            return
          }
          setTimeout(() => resolve(current), 250)
        }),
    )
  }

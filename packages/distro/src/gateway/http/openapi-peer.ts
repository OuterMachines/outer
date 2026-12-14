type PeerOpenApiAnswers = Readonly<Record<string, string>>

const component = (name: string) => ({ $ref: `#/components/schemas/${name}` })

function answers(
  status: string,
  response: string,
  refusals: PeerOpenApiAnswers,
) {
  return {
    [status]: {
      description: response,
      content: { "application/json": { schema: component(response) } },
    },
    ...Object.fromEntries(
      Object.entries(refusals).map(([code, description]) => [
        code,
        { description },
      ]),
    ),
  }
}

function operation(input: {
  readonly tag: string
  readonly operationId: string
  readonly description: string
  readonly request?: string
  readonly status?: string
  readonly response: string
  readonly refusals: PeerOpenApiAnswers
}) {
  return {
    tags: [input.tag],
    operationId: input.operationId,
    description: input.description,
    parameters: [],
    ...(input.request === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: component(input.request) },
            },
          },
        }),
    responses: answers(input.status ?? "200", input.response, input.refusals),
  }
}

export const syncFaultTasksAfterParameter = {
  name: "syncFaultTasksAfter",
  in: "query",
  required: false,
  allowEmptyValue: true,
  schema: { type: "string" },
  description:
    "Pass an empty string for the first page of this computer's affected Tasks, or the preceding page's nextAfter.",
}

const COMPUTERS_SIGNED_IN =
  "Reading or changing this person's computers needs their session or a paired computer's token."
const COMPUTERS_REFUSED =
  "The fleet refused the change: not allowed (403) or not possible in its present state (409), with a code and message."
const PAIRING_CODE_WRONG =
  "The code is not one this computer made; it counts as a wrong try against every waiting computer code, as redeeming it does."
const PAIRING_CODE_UNUSABLE =
  "The code was used, expired, replaced, stopped after too many wrong tries, or connects a client rather than a computer."

export const peerOpenApiPaths = {
  "/gateway/v1/computers/continuity": {
    get: {
      ...operation({
        tag: "computers",
        operationId: "computers.continuity",
        description:
          "Read current network paths, recent route decisions, offline access and pending changes for the signed-in person.",
        response: "ComputerContinuity",
        refusals: { "401": "Sign in to see this person's connections." },
      }),
      parameters: [
        {
          name: "taskId",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "Include progress for one Task the person owns.",
        },
      ],
    },
  },
  "/gateway/v1/computers/pair": {
    get: {
      ...operation({
        tag: "computers",
        operationId: "computers.pair.overview",
        description:
          "This person's computers, this computer among them, and how to add one.",
        response: "ComputerPairingOverview",
        refusals: {
          "401": COMPUTERS_SIGNED_IN,
          "403": COMPUTERS_REFUSED,
          "409": COMPUTERS_REFUSED,
        },
      }),
      parameters: [syncFaultTasksAfterParameter],
    },
  },
  "/gateway/v1/computers/pair/info": {
    get: {
      ...operation({
        tag: "computers",
        operationId: "computers.pair.info",
        description:
          "This computer's key and address, which a new computer pins before it asks to join; it needs no sign-in.",
        response: "ComputerPairingInfo",
        refusals: { "403": COMPUTERS_REFUSED, "409": COMPUTERS_REFUSED },
      }),
      security: [],
    },
    post: {
      ...operation({
        tag: "computers",
        operationId: "computers.pair.infoForCode",
        description:
          "This computer's key and address with the person a computer pairing code adds a computer for, which a new computer holding that code signs its own key for before it asks to join; it needs no sign-in and never spends the code.",
        request: "ComputerPairingCodeInput",
        response: "ComputerPairingInfo",
        refusals: { "403": PAIRING_CODE_WRONG, "409": PAIRING_CODE_UNUSABLE },
      }),
      security: [],
    },
  },
  "/gateway/v1/computers/pair/remove": {
    post: operation({
      tag: "computers",
      operationId: "computers.pair.remove",
      description: "Remove a computer from this person's fleet.",
      request: "ComputerRemoveInput",
      response: "ComputerRemoveResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/computers/lead": {
    post: operation({
      tag: "computers",
      operationId: "computers.lead.order.set",
      description:
        "Choose which of this person's computers leads them, and the order the others take over in when it is away.",
      request: "ComputerLeadOrderInput",
      response: "ComputerLeadOrderResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/computers/lead/take-over": {
    post: operation({
      tag: "computers",
      operationId: "computers.lead.takeOver",
      description:
        "Take over as this person's lead computer on this computer immediately while the lead is disconnected, either temporarily (handing back when the preferred lead returns) or permanently (moving this computer to first in the lead order).",
      request: "ComputerLeadTakeOverInput",
      response: "ComputerLeadTakeOverResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/computers/offline": {
    post: operation({
      tag: "computers",
      operationId: "computers.offline.set",
      description:
        "Allow or withdraw offline collaboration from another of your computers for selected Folders and sandboxed Places in this Space. A grant is valid for at most eight hours.",
      request: "ComputerOfflineInput",
      response: "ComputerOfflineResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/computers/pair/update": {
    post: operation({
      tag: "computers",
      operationId: "computers.pair.update",
      description:
        "Ask a computer of this person's fleet to update its Outer: this computer itself, or another through the lead as a services channel call.",
      request: "ComputerUpdateOuterInput",
      response: "ComputerUpdateOuterResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/computers/pair/check": {
    post: operation({
      tag: "computers",
      operationId: "computers.pair.check",
      description:
        "Ask a computer of this person's fleet to check now for a newer Outer: this computer itself, or another through the lead as a services channel call.",
      request: "ComputerUpdateOuterInput",
      response: "ComputerUpdateOuterResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/computers/pair/resync": {
    post: operation({
      tag: "computers",
      operationId: "computers.pair.resync",
      description:
        "Ask a computer of this person's fleet to resync stalled or lagging Tasks from its lead: this computer itself, or another through the lead as a services channel call.",
      request: "ComputerResyncInput",
      response: "ComputerResyncResult",
      refusals: {
        "401": COMPUTERS_SIGNED_IN,
        "403": COMPUTERS_REFUSED,
        "409": COMPUTERS_REFUSED,
      },
    }),
  },
  "/gateway/v1/served-ports/resolve": {
    post: operation({
      tag: "task",
      operationId: "servedPorts.resolve",
      description:
        "What a port a Task opened in one of its places is for the person asking now: open or closed, the address to show, and the address to open or connect to from here.",
      request: "ServedPortRef",
      response: "ServedPortView",
      refusals: {
        "401":
          "Only a signed-in person or one of their paired apps resolves it.",
      },
    }),
  },
  "/gateway/v1/internal/computer/outer-names": {
    get: operation({
      tag: "computer",
      operationId: "computer.outerNames.get",
      description:
        "Whether .outer names work for every program on this computer.",
      response: "OuterNamesOnThisComputer",
      refusals: {
        "401": "Only a signed-in person reads it.",
        "403": "Only this computer's owner reads it.",
      },
    }),
    post: operation({
      tag: "computer",
      operationId: "computer.outerNames.change",
      description:
        "Turn .outer names on or off for every program on this computer; the computer asks its owner for the administrator password once.",
      request: "OuterNamesChange",
      response: "OuterNamesOnThisComputer",
      refusals: {
        "401": "Only a signed-in person changes it.",
        "403": "Only this computer's owner changes it.",
        "409": "The change was not made.",
      },
    }),
  },
}

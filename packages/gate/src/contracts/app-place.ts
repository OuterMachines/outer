import { Schema } from "effect"

const Text = Schema.Trim.check(Schema.isMinLength(1))

export const APP_PLACE_LIST_METHOD = "outer/app_place/list"
export const APP_PLACE_PAIR_METHOD = "outer/app_place/pair"
export const APP_PLACE_DESCRIBE_METHOD = "outer/app_place/describe"
export const APP_PLACE_END_SESSION_METHOD = "outer/app_place/end_session"
export const APP_PLACE_CALL_META = "outer/app_place"
export const APP_PLACE_FILES_META = "outer/app_place/files"

export const AppPlaceFileSchema = Schema.Struct({
  path: Text,
  mediaType: Text,
  name: Text,
}).annotate({
  identifier: "AppPlaceFile",
  description:
    "A file a tool made on the place server's computer, inside the server's own folder, such as a recording or a demonstration's steps. A tool result names its files under the app place files meta key, and Outer keeps each as a file of the Task.",
})
export type AppPlaceFile = Schema.Schema.Type<typeof AppPlaceFileSchema>

export const AppPlaceDeclarationSchema = Schema.Struct({
  kind: Text.annotate({
    description:
      "What kind of app each place of this server is, such as browser. The places tool and approval cards say it.",
  }),
  program: Schema.optional(
    Schema.Struct({
      packId: Text,
      entrypoint: Text,
    }).annotate({
      description:
        "The runtime pack whose program the place server runs on its computer. Outer locates it and hands its path to the server. Absent when the server drives an app the person installed themselves, which it finds on its computer.",
    }),
  ),
  reads: Schema.Array(Text).annotate({
    description:
      "The tools that only look: under the ask permission they run without a card. Every other tool asks first.",
  }),
  handoff: Schema.optional(
    Text.annotate({
      description:
        "The tool that hands control to the person. Outer shows it as a card naming the place and waits for Continue.",
    }),
  ),
  files: Schema.optional(
    Schema.Array(Text).annotate({
      description:
        "The tools whose images, and the files their results name, are kept as the Task's files.",
    }),
  ),
  asks: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "False when no tool of these places ever asks first, as for a simulator that holds none of the person's data: no card is shown and the Space has no acting setting for them. Absent or true, acting tools ask under the Space's acting setting.",
    }),
  ),
  wakes: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "True when the server starts an asleep place itself on its first call, as a shut-down simulator boots: a call to an asleep place then runs instead of being refused.",
    }),
  ),
  fillsLogins: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "False when Outer must never fill a saved login into a call to these places, such as a terminal, where the person types a secret after the hand-over: a call carrying a login or a stand-in such as {{password}} is refused before anything is asked.",
    }),
  ),
  describes: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "True when the server says in words what every acting call will do and the whole command it runs: a call it does not describe is refused instead of asked about with a bare card.",
    }),
  ),
  pairs: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "False when the server finds its places on its computer by itself, such as the simulators Xcode has, so the person attaches them without pairing anything. Absent or true, the person pairs each place first.",
    }),
  ),
}).annotate({
  identifier: "AppPlaceDeclaration",
  description:
    "A plugin's MCP server whose tools act in an app on a computer, such as the person's own browser. Each running app it reports is a place a Space can attach; every call names its place, is judged by that place's rules and is recorded with it.",
})
export type AppPlaceDeclaration = Schema.Schema.Type<
  typeof AppPlaceDeclarationSchema
>

export const AppPlaceStateSchema = Schema.Literals(["running", "asleep"])

export const AppPlaceListedSchema = Schema.Struct({
  placeId: Text,
  name: Text,
  state: AppPlaceStateSchema,
  detail: Schema.optional(Schema.String),
})
export type AppPlaceListed = Schema.Schema.Type<typeof AppPlaceListedSchema>

export const AppPlaceListResultSchema = Schema.Struct({
  places: Schema.Array(AppPlaceListedSchema),
})

export const AppPlacePairResultSchema = Schema.Struct({
  code: Text,
  address: Text,
  expiresInSeconds: Schema.Int,
  steps: Text,
  links: Schema.Array(Schema.Struct({ label: Text, url: Text })),
})
export type AppPlacePairResult = Schema.Schema.Type<
  typeof AppPlacePairResultSchema
>

export const AppPlaceRulesSchema = Schema.Struct({
  session: Text,
  allowedSites: Schema.Array(Text),
  readOnly: Schema.Boolean,
  label: Schema.optional(
    Text.annotate({
      description:
        "What the person calls the Task, such as its title, for an app that shows the Task's session by name.",
    }),
  ),
})
export type AppPlaceRules = Schema.Schema.Type<typeof AppPlaceRulesSchema>

export const AppPlaceDescribeResultSchema = Schema.Struct({
  site: Schema.NullOr(Schema.String),
  handoff: Schema.optional(Schema.String),
  action: Schema.optional(
    Text.annotate({
      description:
        "What the call will do, in words a person reads, such as typing npm test into the Tests tab. The card asking for it says this.",
    }),
  ),
  runs: Schema.optional(
    Text.annotate({
      description:
        "The exact command the call runs, whole, which the card shows under what it will do.",
    }),
  ),
  refused: Schema.optional(
    Text.annotate({
      description:
        "Why the call must not run, said before anyone is asked, such as typing into a terminal that is reading a password. Outer refuses the call with this sentence and shows no card.",
    }),
  ),
})
export type AppPlaceDescribeResult = Schema.Schema.Type<
  typeof AppPlaceDescribeResultSchema
>

export const AppPlaceSettingsSchema = Schema.Struct({
  places: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description:
        "The places a Space may use, each a place id with the computer it is on after @, by its id or name, such as browser-chrome@<computer id>. A place id with no computer is on the computer the Task thinks on.",
    }),
  ),
  allowedSites: Schema.optional(Schema.Array(Schema.String)),
  readOnly: Schema.optional(Schema.Boolean),
  permission: Schema.optional(Schema.Literals(["ask", "allow"])),
}).annotate({
  identifier: "AppPlaceSettings",
  description:
    "A Space's settings of an app place plugin: the places it may use, the sites they may open, whether they may only look, and whether acting asks first.",
})
export type AppPlaceSettings = Schema.Schema.Type<typeof AppPlaceSettingsSchema>

export const AppPlaceSummarySchema = Schema.Struct({
  placeId: Text,
  name: Text,
  kind: Text,
  pluginId: Text,
  state: AppPlaceStateSchema,
  detail: Schema.optional(Schema.String),
  computer: Text,
  computerId: Text,
  spaces: Schema.Array(Text),
})
export type AppPlaceSummary = Schema.Schema.Type<typeof AppPlaceSummarySchema>

export const AppPlaceOfferSchema = Schema.Struct({
  pluginId: Text,
  kind: Text,
  pairs: Schema.Boolean,
}).annotate({
  identifier: "AppPlaceOffer",
  description:
    "An installed plugin that pairs apps on this computer as places, and the kind of app it pairs, such as browser.",
})
export type AppPlaceOffer = Schema.Schema.Type<typeof AppPlaceOfferSchema>

export const AppPlacesListResultSchema = Schema.Struct({
  offers: Schema.Array(AppPlaceOfferSchema),
  places: Schema.Array(AppPlaceSummarySchema),
}).annotate({ identifier: "AppPlacesListResult" })

export const AppPlaceInSpaceSchema = Schema.Struct({
  placeId: Text.annotate({
    description:
      "The name the Space's Tasks call the place by, such as rex, or rex@omarchy when another computer has a place of the same id.",
  }),
  name: Schema.optional(
    Text.annotate({
      description:
        "What the app calls the place. Absent when its computer did not answer.",
    }),
  ),
  kind: Text,
  pluginId: Text,
  computer: Text,
  computerId: Text,
  state: Schema.optional(
    Schema.Literals(["running", "asleep", "unreachable"]).annotate({
      description:
        "Whether the place can be used now. Absent for a place on another computer that is reachable, whose app only answers a Task.",
    }),
  ),
  detail: Schema.optional(Schema.String),
}).annotate({
  identifier: "AppPlaceInSpace",
  description:
    "An app place a Space's Tasks may use: an app on one of the person's computers named in the Space's settings of the plugin that offers it, such as a Rex server.",
})
export type AppPlaceInSpace = Schema.Schema.Type<typeof AppPlaceInSpaceSchema>

export const AppPlacesInSpaceResultSchema = Schema.Struct({
  places: Schema.Array(AppPlaceInSpaceSchema),
}).annotate({ identifier: "AppPlacesInSpaceResult" })

export const AppPlacesPairInputSchema = Schema.Struct({
  pluginId: Text,
}).annotate({ identifier: "AppPlacesPairInput" })

export const AppPlacesPairResultSchema = Schema.Struct({
  pluginId: Text,
  computer: Text,
  code: Text,
  address: Text,
  expiresInSeconds: Schema.Int,
  steps: Text,
  links: Schema.Array(Schema.Struct({ label: Text, url: Text })),
}).annotate({ identifier: "AppPlacesPairResult" })

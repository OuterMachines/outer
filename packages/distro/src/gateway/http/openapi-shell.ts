const componentRef = (name: string) => ({
  $ref: `#/components/schemas/${name}`,
})

const jsonAnswer = (component: string) => ({
  description: component,
  content: { "application/json": { schema: componentRef(component) } },
})

const jsonBody = (component: string) => ({
  required: true,
  content: { "application/json": { schema: componentRef(component) } },
})

const pathParameter = (name: string, description: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string" },
})

const queryParameter = (input: {
  readonly name: string
  readonly description: string
  readonly required: boolean
}) => ({
  name: input.name,
  in: "query",
  required: input.required,
  description: input.description,
  schema: { type: "string" },
})

const spaceRollup = (input: {
  readonly operationId: string
  readonly summary: string
  readonly component: string
  readonly parameters?: ReadonlyArray<ReturnType<typeof queryParameter>>
}) => ({
  get: {
    tags: ["spaces"],
    operationId: input.operationId,
    summary: input.summary,
    ...(input.parameters === undefined ? {} : { parameters: input.parameters }),
    responses: {
      "200": jsonAnswer(input.component),
      "401": {
        description: "A stable authenticated Space principal is required.",
      },
    },
  },
})

const endpointIdParameter = pathParameter(
  "endpointId",
  "The webhook endpoint's id.",
)

const folderIdParameter = pathParameter(
  "folderId",
  "The Folder whose custody is fetched.",
)

const custodyFetchAnswers = {
  "400": {
    description:
      "Only an authenticated git-upload-pack fetch is supported, or the Folder id is malformed.",
  },
  "401": {
    description:
      "Authentication, or the short-lived Folder grant in x-outer-folder-fetch-token, is missing.",
  },
  "403": {
    description:
      "Folder custody fetch is available only over a private network.",
  },
}

export const shellOpenApiPaths = {
  "/gateway/v1/internal/users/me/app-places": {
    get: {
      tags: ["app-places"],
      operationId: "appPlaces.list",
      summary:
        "The app places on this computer, such as the person's paired browsers, whether each is running or asleep, and the Spaces each is attached to.",
      responses: {
        "200": jsonAnswer("AppPlacesListResult"),
        "400": {
          description: "An app place server could not be read.",
        },
        "401": { description: "Missing authenticated user." },
      },
    },
  },
  "/gateway/v1/internal/users/me/app-places/spaces/{spaceSlug}": {
    get: {
      tags: ["app-places"],
      operationId: "appPlaces.space",
      summary:
        "The app places a Space's Tasks may use, such as its Rex servers, on any of the person's computers: whether each on this computer is running or asleep, and whether another computer could not be reached.",
      parameters: [pathParameter("spaceSlug", "The Space, by its slug or id.")],
      responses: {
        "200": jsonAnswer("AppPlacesInSpaceResult"),
        "401": { description: "Missing authenticated user." },
        "404": { description: "The person has no such Space." },
      },
    },
  },
  "/gateway/v1/apps/app-places/spaces/{spaceSlug}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appPlaces.space",
      summary:
        "The app places a Space's Tasks may use, such as its Rex servers, on any of the person's computers, as appPlaces.space answers, read by the person's paired app.",
      parameters: [pathParameter("spaceSlug", "The Space, by its slug or id.")],
      responses: {
        "200": jsonAnswer("AppPlacesInSpaceResult"),
        "401": { description: "Missing authenticated user." },
        "404": { description: "The person has no such Space." },
      },
    },
  },
  "/gateway/v1/internal/users/me/app-places/pair": {
    post: {
      tags: ["app-places"],
      operationId: "appPlaces.pair",
      summary:
        "Start pairing an app with this computer, such as a browser through its extension: returns a one-time code, the address to enter, the steps and links to the extension.",
      requestBody: jsonBody("AppPlacesPairInput"),
      responses: {
        "200": jsonAnswer("AppPlacesPairResult"),
        "400": {
          description:
            "The plugin offers no app place on this computer, or its server could not mint a code.",
        },
        "401": { description: "Missing authenticated user." },
      },
    },
  },
  "/gateway/v1/internal/spaces/plugins": spaceRollup({
    operationId: "spaces.pluginUsage",
    summary: "Which Spaces use each installed plugin, across every Space.",
    component: "PluginSpaceUsageResult",
  }),
  "/gateway/v1/internal/spaces/last-message": spaceRollup({
    operationId: "spaces.lastMessage",
    summary: "When each of the person's Spaces last had a message.",
    component: "SpaceLastMessageResult",
    parameters: [
      queryParameter({
        name: "spaceSlug",
        description:
          "Only this Space, which the answer leaves out when the person has no such Space; every Space when absent.",
        required: false,
      }),
    ],
  }),
  "/gateway/v1/internal/spaces/health": spaceRollup({
    operationId: "spaces.health",
    summary:
      "Compile status, diagnostics and access visibility of every listed Space.",
    component: "SpaceHealthResult",
  }),
  "/gateway/v1/internal/space-folders/diff-artifact": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.getDiffArtifact",
      summary: "Read the full diff a Folder receipt names by artifact id.",
      parameters: [
        queryParameter({
          name: "folderId",
          description: "The Folder the artifact belongs to.",
          required: true,
        }),
        queryParameter({
          name: "artifactId",
          description: "The diff artifact id from the receipt.",
          required: true,
        }),
      ],
      responses: {
        "200": jsonAnswer("FolderDiffArtifactResult"),
        "400": { description: "The Folder or artifact id is malformed." },
        "401": {
          description:
            "Authentication is missing, or a computer token asked for a person's control operation.",
        },
      },
    },
  },
  "/gateway/v1/internal/space-folders/fetch/{folderId}/info/refs": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.fetch.advertise",
      summary:
        "Git smart-HTTP ref advertisement for a Folder's custody, under a short-lived fetch grant.",
      parameters: [
        folderIdParameter,
        queryParameter({
          name: "service",
          description: "Must be git-upload-pack.",
          required: true,
        }),
      ],
      responses: {
        "200": {
          description: "The git-upload-pack ref advertisement.",
          content: {
            "application/x-git-upload-pack-advertisement": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...custodyFetchAnswers,
      },
    },
  },
  "/gateway/v1/internal/space-folders/fetch/{folderId}/git-upload-pack": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.fetch.uploadPack",
      summary:
        "Git smart-HTTP upload-pack exchange for a Folder's custody, under a short-lived fetch grant.",
      parameters: [folderIdParameter],
      requestBody: {
        required: true,
        content: {
          "application/x-git-upload-pack-request": {
            schema: { type: "string", format: "binary" },
          },
        },
      },
      responses: {
        "200": {
          description: "The git-upload-pack result.",
          content: {
            "application/x-git-upload-pack-result": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...custodyFetchAnswers,
      },
    },
  },
  "/gateway/v1/internal/users/me/webhooks/endpoints": {
    get: {
      tags: ["webhooks"],
      operationId: "users.me.webhooks.endpoints.list",
      summary: "List the person's webhook endpoints and how each is reached.",
      responses: {
        "200": jsonAnswer("GatewayWebhookEndpointList"),
        "401": { description: "Missing authenticated user." },
      },
    },
    post: {
      tags: ["webhooks"],
      operationId: "users.me.webhooks.endpoints.create",
      summary:
        "Create a webhook endpoint; its secret is returned once, with its URL.",
      requestBody: jsonBody("GatewayWebhookEndpointCreateInput"),
      responses: {
        "201": jsonAnswer("GatewayWebhookEndpointWithSecret"),
        "400": {
          description:
            "The input is malformed, or names the task provider, whose endpoints a standing Task's trigger creates.",
        },
        "401": { description: "Missing authenticated user." },
      },
    },
  },
  "/gateway/v1/internal/users/me/webhooks/endpoints/{endpointId}": {
    patch: {
      tags: ["webhooks"],
      operationId: "users.me.webhooks.endpoints.update",
      summary: "Change a webhook endpoint's name, Space, event or signing.",
      parameters: [endpointIdParameter],
      requestBody: jsonBody("GatewayWebhookEndpointUpdateInput"),
      responses: {
        "200": jsonAnswer("GatewayWebhookEndpointManagement"),
        "400": {
          description:
            "The input is malformed, or the endpoint belongs to a standing Task's trigger.",
        },
        "401": { description: "Missing authenticated user." },
        "404": { description: "The person has no endpoint with this id." },
      },
    },
    delete: {
      tags: ["webhooks"],
      operationId: "users.me.webhooks.endpoints.delete",
      summary: "Delete a webhook endpoint.",
      parameters: [endpointIdParameter],
      responses: {
        "200": jsonAnswer("GatewayWebhookEndpointDeleted"),
        "400": {
          description: "The endpoint belongs to a standing Task's trigger.",
        },
        "401": { description: "Missing authenticated user." },
      },
    },
  },
  "/gateway/v1/internal/users/me/webhooks/endpoints/{endpointId}/rotate": {
    post: {
      tags: ["webhooks"],
      operationId: "users.me.webhooks.endpoints.rotate",
      summary:
        "Replace a webhook endpoint's secret; the new secret is returned once.",
      parameters: [endpointIdParameter],
      responses: {
        "200": jsonAnswer("GatewayWebhookEndpointWithSecret"),
        "400": {
          description: "The endpoint belongs to a standing Task's trigger.",
        },
        "401": { description: "Missing authenticated user." },
        "404": { description: "The person has no endpoint with this id." },
      },
    },
  },
} as const

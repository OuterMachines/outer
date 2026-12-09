export const executionSettingsModelsParameter = {
  name: "models",
  in: "query",
  required: false,
  description:
    "all lists every model each harness offers in the Space, connected or not, for a page that offers to connect one. Without it each harness lists the models that are available now and those the Space names in its roles, its model selection or its agent.",
  schema: { type: "string", enum: ["all"] },
}

const messagePath = (
  operationId: string,
  request: string,
  response: string,
) => ({
  post: {
    tags: ["user spaces"],
    operationId,
    parameters: [
      {
        name: "spaceSlug",
        in: "path",
        required: true,
        schema: { type: "string" },
      },
      executionSettingsModelsParameter,
    ],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: { $ref: `#/components/schemas/${request}` },
        },
      },
    },
    responses: {
      "200": {
        description: response,
        content: {
          "application/json": {
            schema: { $ref: `#/components/schemas/${response}` },
          },
        },
      },
      "400": { description: "The message action is invalid or unavailable." },
      "401": { description: "Authentication is required." },
    },
  },
})

export const spaceMessageOpenApiPaths = {
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/permissions": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.permissions.get",
      description:
        "What a Space may do and who may do it: where its Task runs, its VM network, members, processors and model routes, tools and callables, and the accounts its Task can use. Readable by the Space's owner and the active members of a shared Space; a member names the shared Space by its slug or its id.",
      parameters: [
        {
          name: "spaceSlug",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          description: "GatewaySpacePermissionsResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySpacePermissionsResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "403": { description: "App and Task tokens cannot read it." },
        "404": { description: "The Space is not visible to you." },
        "409": {
          description: "More than one visible shared Space has that slug.",
        },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/members": {
    post: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.members.add",
      description:
        "Share a Space you own with another person who has an account on this computer: they become a member, see the Space's Tasks and send their own requests there under its rules and their own authority. Adding someone who is already a member returns their membership. Only the owner, with their own session, may add a member; app and Task tokens cannot.",
      parameters: [
        {
          name: "spaceSlug",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/GatewaySpaceMemberAddInput" },
          },
        },
      },
      responses: {
        "200": {
          description: "GatewaySpaceMemberResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySpaceMemberResponse",
              },
            },
          },
        },
        "400": { description: "The request does not name a person." },
        "401": { description: "Authentication is required." },
        "403": { description: "App and Task tokens cannot share a Space." },
        "404": {
          description:
            "You own no Space by that name, or the person has no account on this computer.",
        },
        "409": {
          description:
            "The person is the owner, the Space is the account Space, or their membership has ended.",
        },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/vm-setup": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.vmSetup.status",
      parameters: [
        {
          name: "spaceSlug",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
        {
          name: "placeId",
          in: "query",
          required: true,
          schema: { type: "string" },
        },
        {
          name: "computer",
          in: "query",
          required: false,
          description:
            "The computer that runs the VM, when more than one of the person's computers attach a place of this id to the Space.",
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          description: "GatewaySpaceVmSetupStatusResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySpaceVmSetupStatusResponse",
              },
            },
          },
        },
        "400": { description: "VM setup status is unreadable." },
        "401": { description: "Authentication is required." },
        "404": { description: "The Space is unavailable." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/place-running": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.placeRunning",
      parameters: [
        {
          name: "spaceSlug",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
        {
          name: "placeId",
          in: "query",
          required: true,
          schema: { type: "string" },
        },
        {
          name: "computer",
          in: "query",
          required: false,
          description:
            "The computer that runs the place; this computer when absent.",
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          description: "GatewaySpacePlaceRunningResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySpacePlaceRunningResponse",
              },
            },
          },
        },
        "400": {
          description: "No place or an unknown computer was named.",
        },
        "401": { description: "Authentication is required." },
        "404": { description: "The Space is unavailable." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/execution-settings": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.executionSettings.get",
      description:
        "Read a Space's execution settings: its processors, providers and model choices, the places it can run in with their permissions and web access, the order Tasks are placed in, and defaults. Each model is listed once, under its harness in processors[].models, and choices name them by choiceId. A read changes nothing and never asks for approval; configure changes them.",
      parameters: [
        {
          name: "spaceSlug",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
        executionSettingsModelsParameter,
      ],
      responses: {
        "200": {
          description: "GatewaySpaceMessageActionResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySpaceMessageActionResponse",
              },
            },
          },
        },
        "400": { description: "The Space is unavailable." },
        "401": { description: "Authentication is required." },
      },
    },
    ...messagePath(
      "users.me.spaces.executionSettings.configure",
      "GatewaySpaceExecutionSettingsInput",
      "GatewaySpaceMessageActionResponse",
    ),
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/execution-settings/administrator":
    messagePath(
      "users.me.spaces.executionSettings.administrator",
      "GatewaySpacePlaceAdministratorInput",
      "GatewaySpaceMessageActionResponse",
    ),
}

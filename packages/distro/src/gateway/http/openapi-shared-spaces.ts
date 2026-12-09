const spaceSlugParameter = {
  name: "spaceSlug",
  in: "path",
  required: true,
  schema: { type: "string" },
}

const spaceIdParameter = {
  name: "spaceId",
  in: "path",
  required: true,
  schema: { type: "string" },
}

export const sharedSpacesOpenApiPaths = {
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/sharing": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.sharing.get",
      description:
        "Read the cross-person room members (with roles and active/revoked status) and pending invites for a Space you own.",
      parameters: [spaceSlugParameter],
      responses: {
        "200": {
          description: "GatewaySharedSpaceSharingResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySharedSpaceSharingResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "403": { description: "Only the Space owner may read room sharing." },
        "404": { description: "You own no Space by that name." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/invites": {
    post: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.invites.create",
      description:
        "Create a one-time invite link and code for another person to join a Space you own as a contributor or viewer.",
      parameters: [spaceSlugParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/GatewaySharedSpaceInviteCreateInput",
            },
          },
        },
      },
      responses: {
        "201": {
          description: "GatewaySharedSpaceInviteCreatedResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySharedSpaceInviteCreatedResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "403": { description: "Only the Space owner may create invites." },
        "404": { description: "You own no Space by that name." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/invites/{inviteId}": {
    delete: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.invites.revoke",
      description: "Revoke a pending shared Space invite before it is used.",
      parameters: [
        spaceSlugParameter,
        {
          name: "inviteId",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          description: "GatewaySharedSpaceInviteRevokedResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySharedSpaceInviteRevokedResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "403": { description: "Only the Space owner may revoke invites." },
        "404": { description: "Invite not found." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/members/{memberId}": {
    patch: {
      tags: ["user spaces"],
      operationId: "users.me.spaces.members.update",
      description:
        "Change a shared Space guest's role (contributor or viewer) or revoke/restore their access immediately.",
      parameters: [
        spaceSlugParameter,
        {
          name: "memberId",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/GatewaySharedSpaceMemberUpdateInput",
            },
          },
        },
      },
      responses: {
        "200": {
          description: "GatewaySharedSpaceMemberResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySharedSpaceMemberResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "403": { description: "Only the Space owner may update members." },
        "404": { description: "Member not found." },
      },
    },
  },
  "/gateway/v1/internal/users/me/shared-spaces": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.sharedSpaces.list",
      description:
        "List remote shared Spaces this person has joined on other people's Outer computers.",
      responses: {
        "200": {
          description: "GatewayJoinedSharedSpacesResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewayJoinedSharedSpacesResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
      },
    },
  },
  "/gateway/v1/internal/users/me/shared-spaces/join": {
    post: {
      tags: ["user spaces"],
      operationId: "users.me.sharedSpaces.join",
      description:
        "Join another person's shared Space using an invite link or owner address and invite code.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/GatewayJoinedSharedSpaceJoinInput",
            },
          },
        },
      },
      responses: {
        "201": {
          description: "GatewayJoinedSharedSpaceResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewayJoinedSharedSpaceResponse",
              },
            },
          },
        },
        "400": { description: "Invalid invite link, address, or code." },
        "401": { description: "Authentication is required." },
        "403": { description: "Invite refused by the Space owner." },
        "503": {
          description: "The Space owner's computer could not be reached.",
        },
      },
    },
  },
  "/gateway/v1/internal/users/me/shared-spaces/{spaceId}": {
    delete: {
      tags: ["user spaces"],
      operationId: "users.me.sharedSpaces.leave",
      description:
        "Leave a joined remote shared Space and remove it from your Space list.",
      parameters: [spaceIdParameter],
      responses: {
        "200": {
          description: "GatewayJoinedSharedSpaceLeftResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewayJoinedSharedSpaceLeftResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "404": { description: "Shared Space not found." },
      },
    },
  },
  "/gateway/v1/internal/users/me/shared-spaces/{spaceId}/accounts": {
    get: {
      tags: ["user spaces"],
      operationId: "users.me.sharedSpaces.accounts.list",
      description:
        "List the contributor's own Outer model accounts bridged into a shared Space and whether the live model bridge is currently connected.",
      parameters: [spaceIdParameter],
      responses: {
        "200": {
          description: "GatewaySharedSpaceAccountsResponse",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/GatewaySharedSpaceAccountsResponse",
              },
            },
          },
        },
        "401": { description: "Authentication is required." },
        "404": { description: "Shared Space not found." },
      },
    },
  },
}

const pathParameter = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
})

const jsonOf = (component: string) => ({
  "application/json": {
    schema: { $ref: `#/components/schemas/${component}` },
  },
})

const answered = (component: string) => ({
  "200": { description: component, content: jsonOf(component) },
  "400": { description: "The request is not one this operation takes." },
  "401": { description: "Authentication is required." },
  "403": { description: "Only the Space's owner, with their own session." },
  "404": { description: "The Space, token or place is unavailable." },
})

const joinedPlacePaths = (input: {
  readonly base: string
  readonly slug: string
  readonly operation: string
  readonly tag: string
}) => {
  const slugParameter = pathParameter(input.slug)
  return {
    [`${input.base}/place-tokens`]: {
      get: {
        tags: [input.tag],
        operationId: `${input.operation}.placeTokens.list`,
        parameters: [slugParameter],
        responses: answered("GatewayJoinTokenListResponse"),
      },
      post: {
        tags: [input.tag],
        operationId: `${input.operation}.placeTokens.create`,
        parameters: [slugParameter],
        requestBody: {
          required: true,
          content: jsonOf("GatewayJoinTokenCreateInput"),
        },
        responses: answered("GatewayJoinTokenCreatedResponse"),
      },
    },
    [`${input.base}/place-tokens/{tokenId}/revoke`]: {
      post: {
        tags: [input.tag],
        operationId: `${input.operation}.placeTokens.revoke`,
        parameters: [slugParameter, pathParameter("tokenId")],
        responses: answered("GatewayJoinTokenResponse"),
      },
    },
    [`${input.base}/joined-places`]: {
      get: {
        tags: [input.tag],
        operationId: `${input.operation}.joinedPlaces.list`,
        parameters: [slugParameter],
        responses: answered("GatewayJoinedPlaceListResponse"),
      },
    },
    [`${input.base}/joined-places/{placeId}/release`]: {
      post: {
        tags: [input.tag],
        operationId: `${input.operation}.joinedPlaces.release`,
        parameters: [slugParameter, pathParameter("placeId")],
        requestBody: {
          required: false,
          content: jsonOf("GatewayJoinedPlaceReleaseInput"),
        },
        responses: answered("GatewayJoinedPlaceResponse"),
      },
    },
  }
}

export const joinedPlaceOpenApiPaths = {
  ...joinedPlacePaths({
    base: "/gateway/v1/internal/users/me/spaces/{spaceSlug}",
    slug: "spaceSlug",
    operation: "users.me.spaces",
    tag: "user spaces",
  }),
  ...joinedPlacePaths({
    base: "/gateway/v1/apps/spaces/{slug}",
    slug: "slug",
    operation: "apps.spaces",
    tag: "paired apps",
  }),
}

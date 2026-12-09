const schemaRef = (name: string) => ({
  $ref: `#/components/schemas/${name}`,
})

const jsonContent = (name: string) => ({
  "application/json": { schema: schemaRef(name) },
})

export const appsOpenApiPaths = {
  "/gateway/v1/apps/spaces": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.list",
      summary: "List the Spaces this paired app may reach",
      description:
        "The Spaces the person holds that the app connection is approved for, with the admitted fact frontier the list was answered under. With includeDefaultBot=true it also names the person's main Space when the app may reach it.",
      parameters: [
        {
          name: "includeDefaultBot",
          in: "query",
          required: false,
          description: "Set to true to name the person's main Space.",
          schema: { type: "string", enum: ["true", "false"] },
        },
      ],
      responses: {
        "200": {
          description: "AppSpacesResult",
          content: jsonContent("AppSpacesResult"),
        },
        "401": {
          description: "A stable authenticated Space principal is required.",
        },
        "403": {
          description:
            "The app session cannot use this route or lacks spaces.read.",
        },
      },
    },
  },
}

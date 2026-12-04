import type {
  EnvironmentOnboarding,
  HarnessBindings,
} from "@outer/environment-driver/extensions"
import { Effect, Schema } from "effect"

const StepSchema = Schema.Struct({
  id: Schema.String,
  operation: Schema.String,
  input: Schema.Json,
})
const HarnessFileSchema = Schema.Struct({
  configure: Schema.Json,
  bindings: Schema.Json,
})
const ConfigureSchema = Schema.Struct({ steps: Schema.Array(StepSchema) })
const SpaceStepSchema = Schema.Struct({
  input: Schema.Struct({
    input: Schema.Struct({
      body: Schema.Struct({
        slug: Schema.NonEmptyString,
        displayName: Schema.NonEmptyString,
      }),
    }),
  }),
})

const harnessFiles = {
  claude: () =>
    import("@outer/plugin-claude/scenarios/harness.json", {
      with: { type: "json" },
    }),
  codex: () =>
    import("@outer/plugin-codex/scenarios/harness.json", {
      with: { type: "json" },
    }),
  cursor: () =>
    import("@outer/plugin-cursor/scenarios/harness.json", {
      with: { type: "json" },
    }),
  opencode: () =>
    import("@outer/plugin-opencode/scenarios/harness.json", {
      with: { type: "json" },
    }),
  pi: () =>
    import("@outer/plugin-pi/scenarios/harness.json", {
      with: { type: "json" },
    }),
}

const isHarnessName = (name: string): name is keyof typeof harnessFiles =>
  Object.hasOwn(harnessFiles, name)

function readHarness(harnessName: string) {
  return Effect.gen(function* () {
    if (!isHarnessName(harnessName))
      return yield* Effect.fail(
        `${harnessName} is not a harness this product onboards; it onboards ${Object.keys(harnessFiles).join(", ")}.`,
      )
    const load = harnessFiles[harnessName]
    const harnessFile = `the ${harnessName} plugin's scenarios/harness.json`
    const harness = yield* Effect.tryPromise(load).pipe(
      Effect.flatMap((module) =>
        Schema.decodeUnknownEffect(HarnessFileSchema)(module.default),
      ),
      Effect.mapError(() => `${harnessFile} is malformed.`),
    )
    return { harness, harnessFile }
  })
}

export const harnessBindings: HarnessBindings = ({ harness }) =>
  readHarness(harness).pipe(Effect.map((read) => read.harness.bindings))

export const onboardPlace: EnvironmentOnboarding = ({ onboarded }) =>
  Effect.gen(function* () {
    const { harness, harnessFile } = yield* readHarness(onboarded)
    const configure = yield* Schema.decodeUnknownEffect(ConfigureSchema)(
      harness.configure,
    ).pipe(Effect.mapError(() => `${harnessFile} has no configure unit.`))
    const space = yield* Schema.decodeUnknownEffect(SpaceStepSchema)(
      configure.steps.find((step) => step.id === "space"),
    ).pipe(
      Effect.mapError(
        () => `${harnessFile} has no configure step that makes the Space.`,
      ),
    )
    const { slug, displayName } = space.input.input.body
    const document: Schema.Json = {
      bindings: { harness: harness.bindings },
      scenarios: [
        harness.configure,
        {
          id: "onboarded",
          lane: "L2",
          budgetMs: 120000,
          prerequisites: [
            "The harness's configure unit has completed in this environment",
          ],
          artifacts: {
            shows: `The first person has finished setup the way the app's onboarding finishes it: ${displayName} is their Main Space, their setup is complete, and their first visit to it brought its one greeting, which is answered, so the next model request held is the next turn the person or a unit starts`,
          },
          requires: ["harness"],
          steps: [
            {
              id: "onboarded-main",
              operation: "api.invoke",
              input: {
                operationId: "gateway.internal.bots.designate",
                input: {
                  path: { spaceSlug: slug },
                  body: {
                    main: true,
                    look: { agentName: displayName, avatar: null, color: null },
                  },
                },
                select: "/data/setupFinished",
              },
              assert: [{ pointer: "", expect: { equals: true } }],
            },
            {
              id: "onboarded-setup",
              operation: "api.invoke",
              input: {
                operationId: "gateway.internal.userSetup.update",
                input: { body: { kind: "complete", flowVersion: 1 } },
                select: "/data/status",
              },
              assert: [{ pointer: "", expect: { equals: "completed" } }],
            },
            {
              id: "onboarded-visit",
              operation: "socket.open",
              input: { spaceSlug: slug },
              retain: "/connectionId",
              assert: [{ pointer: "/state", expect: { equals: "open" } }],
            },
            {
              id: "onboarded-greeting",
              operation: "wait",
              input: {
                kind: "model",
                match: { messageIncludes: ["space-first-started"] },
                timeoutMs: 60000,
              },
              retain: "/0/requestId",
              assert: [{ pointer: "", expect: { length: 1 } }],
            },
            {
              id: "onboarded-greeting-answered",
              operation: "model.respond",
              input: {
                requestId: { $binding: "onboarded-greeting" },
                actions: [{ say: "Hello." }],
              },
              assert: [{ pointer: "/responded", expect: { equals: true } }],
            },
            {
              id: "onboarded-visit-closed",
              operation: "socket.close",
              input: { connectionId: { $binding: "onboarded-visit" } },
              assert: [{ pointer: "", expect: { present: true } }],
            },
          ],
        },
      ],
    }
    return document
  })

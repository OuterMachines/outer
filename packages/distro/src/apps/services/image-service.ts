import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  type ImageMade,
  McpImageRequestSchema,
} from "@outer/gate/contracts/images"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import type {
  RuntimeImageInput,
  RuntimeImageReference,
} from "@outer/services/image"
import type { RunnerHostMcpRequestResult } from "@outer/services/sandbox"
import { Effect, Option, Schema, type Types } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  listImageServices,
  resolveSelectedImageService,
  spaceAgentImages,
  spaceImageCatalog,
  imageStateOf,
} from "#outer/apps/services/image-selection"
import {
  readAttemptFolderFile,
  readTaskPlaceFile,
} from "#outer/apps/services/transcription-service"
import { ServiceExecutionPolicySchema } from "@outer/gate/contracts/space-resources"
import {
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { artifactImageRuntime } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { writeRunnerFile } from "#outer/task/invocation/runtime/place-runner-service"
import { placeInTaskFolder } from "#outer/task/composition/task-folder-file"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

const REFERENCE_IMAGE_MAXIMUM_BYTES = 20 * 1024 * 1024
const MADE_IMAGE_MAXIMUM_BYTES = 64 * 1024 * 1024
const IMAGES_DIRECTORY = `${MESSAGE_FILES_DIRECTORY}/images`

const REFERENCE_MEDIA_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
])

const EXTENSION_OF_MADE = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
])

function selectedImageRuntime(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const { personId, spaceId } = input
    const { images } = yield* spaceAgentImages({ personId, spaceId })
    const catalog = yield* spaceImageCatalog({ personId, spaceId })
    const state = imageStateOf(images)
    const service = resolveSelectedImageService({
      state,
      services: yield* listImageServices({ personId, catalog }),
    })
    const unavailable = () =>
      new Error(
        "The Space's image service is unavailable. Check the agent's image service in Settings.",
      )
    if (!service) return yield* Effect.fail(unavailable())
    const { imageServiceId } = service
    const bindings = catalog.sources.flatMap((source) =>
      sourceProviderCapabilities(source, "image_service")
        .filter(
          (record) => metadataString(record.imageServiceId) === imageServiceId,
        )
        .map((record) => ({ source, record })),
    )
    const binding = bindings[0]
    if (
      !binding ||
      bindings.length !== 1 ||
      binding.source.pluginId !== service.pluginId
    )
      return yield* Effect.fail(unavailable())
    const { source, record } = binding
    if (record.execution !== undefined) {
      const policy = yield* Schema.decodeUnknownEffect(
        ServiceExecutionPolicySchema,
        {
          onExcessProperty: "error",
        },
      )(record.execution).pipe(Effect.mapError(unavailable))
      if (policy.mode === "distributed")
        return yield* Effect.fail(
          new Error(
            "This image service requires an independent job. Choose a hosted service to generate images.",
          ),
        )
      if (
        policy.mode !== "hosted" ||
        policy.residency !== "external" ||
        policy.network !== "brokered"
      )
        return yield* Effect.fail(unavailable())
    }
    if (!record.modelEgress) return yield* Effect.fail(unavailable())
    if (state.selectionMode !== "selected")
      return yield* Effect.fail(
        new Error(
          "Choose an external image service explicitly in this Space's agent settings before sending prompts or reference images.",
        ),
      )
    const model = images?.model
    if (
      model !== undefined &&
      service.models &&
      !service.models.some((item) => item.modelId === model)
    )
      return yield* Effect.fail(
        new Error(
          "The selected image model is unavailable from this service. Choose another model in Settings.",
        ),
      )
    const runtime = yield* artifactImageRuntime({
      personId,
      spaceId,
      source,
      imageServiceId,
    })
    return { runtime, model, imageServiceId }
  })
}

function madeImageName(input: {
  readonly mimeType: string
  readonly bytes: Uint8Array
}) {
  return Effect.gen(function* () {
    const extension = EXTENSION_OF_MADE.get(input.mimeType)
    if (extension === undefined)
      return yield* Effect.fail(
        new Error(`The image service answered with a ${input.mimeType} file.`),
      )
    const digest = yield* (yield* Crypto.Crypto).digest("SHA-256", input.bytes)
    return `${IMAGES_DIRECTORY}/${Hex.encode(digest).slice(0, 16)}.${extension}`
  })
}

export function answerImageRequest(input: {
  readonly personId: string
  readonly spaceId: string
  readonly taskId: string
  readonly attemptId: string
  readonly runnerPlace: string | undefined
  readonly callId: string
  readonly params: unknown
}) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(McpImageRequestSchema)(
      input.params,
      { onExcessProperty: "error" },
    ).pipe(
      Effect.mapError(
        () =>
          new Error(
            "An image request names only its call, the prompt, a transparent background, up to five reference image paths and their place.",
          ),
      ),
    )
    if (request.callId !== input.callId)
      return yield* Effect.fail(
        new Error("An image request answers only its own call."),
      )
    const { runtime, model, imageServiceId } =
      yield* selectedImageRuntime(input)
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const work = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "outer-image-",
    })
    const output = path.join(work, "made")
    yield* fileSystem.makeDirectory(output)
    const references: Array<RuntimeImageReference> = []
    for (const [index, named] of (
      request.referenceImagePaths ?? []
    ).entries()) {
      const mimeType = REFERENCE_MEDIA_TYPES.get(
        path.extname(named).slice(1).toLowerCase(),
      )
      if (mimeType === undefined)
        return yield* Effect.fail(
          new Error(
            `${path.basename(named)} is not a PNG, JPEG or WebP image, so it cannot be a reference image.`,
          ),
        )
      const inPlace = readTaskPlaceFile({
        taskId: input.taskId,
        attemptId: input.attemptId,
        runnerPlace: input.runnerPlace,
        place: request.place,
        path: named,
        maximumBytes: REFERENCE_IMAGE_MAXIMUM_BYTES,
        use: "used as a reference image",
      })
      const bytes =
        request.place === undefined
          ? yield* readAttemptFolderFile({
              attemptId: input.attemptId,
              path: named,
              maximumBytes: REFERENCE_IMAGE_MAXIMUM_BYTES,
              use: "used as a reference image",
            }).pipe(Effect.catch(() => inPlace))
          : yield* inPlace
      if (bytes.length === 0)
        return yield* Effect.fail(new Error(`${named} is empty.`))
      const copy = path.join(work, `reference-${String(index)}`)
      yield* fileSystem.writeFile(copy, bytes, { mode: 0o600 })
      references.push({ path: copy, mimeType })
    }
    const making: Types.Mutable<RuntimeImageInput> = {
      prompt: request.prompt,
      outputDirectory: output,
    }
    if (request.transparentBackground !== undefined)
      making.transparentBackground = request.transparentBackground
    if (references.length > 0) making.references = references
    if (model !== undefined) making.model = model
    const made = yield* Effect.tryPromise({
      try: () => runtime.makeImage(making),
      catch: (cause) => new Error(messageFromUnknown(cause)),
    })
    const madePath = yield* fileSystem.realPath(made.path)
    const realOutput = yield* fileSystem.realPath(output)
    if (path.dirname(madePath) !== realOutput)
      return yield* Effect.fail(
        new Error("The image service wrote its image outside its folder."),
      )
    const info = yield* fileSystem.stat(madePath)
    if (info.type !== "File" || Number(info.size) > MADE_IMAGE_MAXIMUM_BYTES)
      return yield* Effect.fail(
        new Error("The image service did not answer with an image file."),
      )
    const bytes = yield* fileSystem.readFile(madePath)
    const named = yield* madeImageName({ mimeType: made.mimeType, bytes })
    const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    const queries = yield* Effect.serviceOption(TaskQueryService)
    if (Option.isSome(folders) && Option.isSome(queries))
      yield* placeInTaskFolder({
        taskId: input.taskId,
        attemptId: input.attemptId,
        path: named,
        bytes,
      }).pipe(
        Effect.provideService(SpaceFolderRuntimeService, folders.value),
        Effect.provideService(TaskQueryService, queries.value),
      )
    else
      yield* writeRunnerFile({
        attemptId: input.attemptId,
        path: named,
        bytes,
      })
    const answer: ImageMade = {
      path: named,
      mimeType: made.mimeType,
      sizeBytes: bytes.byteLength,
      model: made.model,
      imageServiceId,
    }
    const answered: RunnerHostMcpRequestResult = {
      ok: true,
      result: { ...answer },
    }
    return answered
  }).pipe(
    Effect.scoped,
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
    Effect.provide(NodeCrypto.layer),
    Effect.catch((cause) =>
      Effect.succeed<RunnerHostMcpRequestResult>({
        ok: false,
        code: "image_refused",
        message: messageFromUnknown(cause),
      }),
    ),
  )
}

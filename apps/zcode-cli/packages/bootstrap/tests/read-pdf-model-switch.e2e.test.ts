import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeFileSystemAdapter } from "@zcode/adapters/fs";
import { AiSdkModelAdapter } from "@zcode/adapters/model";
import {
  createRegistryModelConfig,
  createRegistryProviderConfig,
  ModelConfig,
  ModelOptionSpecsConfig,
  ModelPropertiesConfig,
  parseProviderConfig,
} from "@zcode/provider";
import { mapAttachmentRefsToTurnAttachments } from "../src/zcode-protocol-v4/commands/attachment-refs.js";
import { mergeColdConversationEvents } from "../src/zcode-protocol-v4/cold-event-merge.js";
import { ConversationTopicPublisher } from "../src/zcode-protocol-v4/index.js";
import { createPdfProviderFixture } from "./helpers/pdf-provider-fixture.js";
import type { ModelSelection as ModelRef, ProviderRegistry } from "@zcode/provider";
import {
  createInMemorySessionEventStore,
  createNodeToolArtifactStore,
  createSqliteSessionStore,
} from "@zcode/adapters/storage";
import {
  createModelId,
  createModelProviderId,
  createProjectId,
  createRootTraceContext,
  createSessionId,
  DefaultRuntimeConfig,
  type PdfDocumentPort,
} from "@zcode/contracts";
import { AgentRuntime } from "@zcode/core";

import { createSessionFacade } from "../src/app/session-facade.js";

const PROVIDER_ID = createModelProviderId("pdf-switch-capture");
const PDF_CAPABLE_MODEL: ModelRef = {
  providerId: PROVIDER_ID,
  modelId: createModelId("pdf-capable"),
};
const PDF_INCAPABLE_MODEL: ModelRef = {
  providerId: PROVIDER_ID,
  modelId: createModelId("pdf-incapable"),
};
const PDF_BYTES = Buffer.from("%PDF-1.4\nZCode PDF model switch fixture\n%%EOF\n", "ascii");
const PDF_OMITTED_TEXT =
  "Media omitted from provider request because the selected model does not support PDF input.";

describe("Read PDF model capability switching E2E", () => {
  it("omits and restores raw PDF data in final provider requests", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-read-pdf-model-switch-e2e-"));
    const pdfPath = join(root, "switchable.pdf");
    const sessionId = createSessionId("read-pdf-model-switch-e2e");
    const sessionStore = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const capture = await startChatCaptureServer(pdfPath);
    const fixture = createPdfProviderFixture(capture.baseURL, PROVIDER_ID, [
      { modelId: PDF_CAPABLE_MODEL.modelId, supportsPdf: true },
      { modelId: PDF_INCAPABLE_MODEL.modelId, supportsPdf: false },
    ]);
    const runtime = new AgentRuntime(
      sessionId,
      {
        mode: "yolo",
        modelSelection: { ...PDF_CAPABLE_MODEL, options: { reasoningLevel: "disabled" } },
        modelStreaming: "off",
        workingDirectory: root,
      },
      {
        artifactStore: createNodeToolArtifactStore({
          imageCacheRootDir: join(root, "image-cache"),
          rootDir: join(root, "artifacts"),
          videoCacheRootDir: join(root, "video-cache"),
        }),
        eventStore: createInMemorySessionEventStore(),
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory: fixture.modelFactory,
        pdfDocumentPort,
        sessionStore,
      },
    );
    const modelSwitcher = createModelSwitcher({
      providerRegistry: fixture.registry,
      root,
      runtime,
      sessionId,
      sessionStore,
    });

    try {
      await writeFile(pdfPath, PDF_BYTES);
      await runtime.executeTurn(`Read ${pdfPath}`);

      expect(capture.bodies).toHaveLength(2);
      expectPdfVisibility(capture.bodies[1]!, PDF_CAPABLE_MODEL, true);

      await modelSwitcher.setModel({
        ...PDF_INCAPABLE_MODEL,
        options: { reasoningLevel: "disabled" },
      });
      await runtime.executeTurn("Continue without PDF support.");

      expect(capture.bodies).toHaveLength(3);
      expectPdfVisibility(capture.bodies[2]!, PDF_INCAPABLE_MODEL, false);

      await modelSwitcher.setModel({
        ...PDF_CAPABLE_MODEL,
        options: { reasoningLevel: "disabled" },
      });
      await runtime.executeTurn("Continue after restoring PDF support.");

      expect(capture.bodies).toHaveLength(4);
      expectPdfVisibility(capture.bodies[3]!, PDF_CAPABLE_MODEL, true);
    } finally {
      runtime.beginShutdown();
      sessionStore.close();
      await closeServer(capture.server);
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("Astra native audio E2E (in-process Responses fixture)", () => {
  it.each([
    ["API key", "off", "active"],
    ["API key", "on", "gateway"],
    ["Codex", "off", "active"],
    ["Codex", "on", "active"],
    ["API key", "off", "reject-upload"],
    ["Codex", "on", "reject-read"],
  ] as const)(
    "sends and restores WAV/MP3 via %s (streaming %s, scenario %s)",
    async (route, streaming, compactRoute) => {
      const root = await mkdtemp(join(tmpdir(), "zcode-astra-audio-"));
      const fileName = "attached.wav";
      const filePath = join(root, fileName);
      const readPath = join(root, "from-read.mp3");
      const mp3 = await readFile(
        new URL(
          "../../../../../packages/ui/src/assets/notification-sounds/task-notification-pop.mp3",
          import.meta.url,
        ),
      );
      const mp3DataUrl = `data:audio/mpeg;base64,${mp3.toString("base64")}`;
      const wave = Buffer.from(
        "524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000",
        "hex",
      );
      const dataUrl = `data:audio/wav;base64,${wave.toString("base64")}`;
      const dbPath = join(root, "session.sqlite");
      const sessionId = createSessionId("astra-audio-e2e");
      let sessionStore = await createSqliteSessionStore({ dbPath });
      const codex = route === "Codex";
      const providerId = createModelProviderId(codex ? "codex-fixture" : "openai-fixture");
      const gatewayId = createModelProviderId("astra-gateway-fixture");
      const officialUrl = codex
        ? "https://chatgpt.com/backend-api/codex"
        : "https://api.openai.com/v1";
      const gatewayUrl = "https://gateway.example/v1";
      const modelId = createModelId("gpt-6.3-astra");
      const accountId = "codex-audio-fixture";
      const providerConfig = (baseUrl: string, codexAccount = false) =>
        createRegistryProviderConfig(
          parseProviderConfig({
            group: "standard-personal",
            access: codexAccount
              ? { type: "codex-account", accountId }
              : { type: "api-key", apiKey: "audio-fixture" },
            api: { type: "openai-responses", baseUrl },
          }),
        );
      const provider = providerConfig(officialUrl, codex);
      const gateway = providerConfig(gatewayUrl);
      const config = createRegistryModelConfig(
        new ModelConfig({
          enabled: true,
          properties: new ModelPropertiesConfig({
            requiresMfjsToolSchema: false,
            contextWindow: 128_000,
            inputFormat: {
              supportsText: true,
              supportsAudio: true,
              supportsImage: true,
              supportsPdf: false,
              supportsVideo: false,
            },
            outputFormat: { supportsText: true },
            supportsToolCall: true,
            supportsJsonSchemaOutput: true,
            supportsNativeWebSearch: false,
            supportsMidConversationSystem: true,
          }),
          optionSpecs: new ModelOptionSpecsConfig({
            reasoningLevel: { values: ["disabled"], map: "{}" },
            maxOutputTokens: { max: 16_000, map: "{}" },
          }),
        }),
      );
      if (!provider.ok || !gateway.ok || !config.ok) throw new Error("invalid Astra fixture");
      const bodies: Array<{ input: Array<Record<string, unknown>> }> = [];
      const targets: string[] = [];
      const callId = "call_read_audio";
      const adapter = new AiSdkModelAdapter({
        env: { ZCODE_RUNTIME_ENV: "test" },
        retry: { maxAttempts: 1 },
        transport: async (input, init) => {
          const request = new Request(input, init);
          targets.push(request.url);
          const body = (await request.json()) as (typeof bodies)[number] & { stream?: boolean };
          if (codex && request.url === `${officialUrl}/responses`) {
            expect(request.headers.get("authorization")).toBe("Bearer codex-audio-fixture-token");
            expect(request.headers.get("chatgpt-account-id")).toBe("codex-audio-fixture-workspace");
            expect(request.redirect).toBe("error");
            expect(body).toMatchObject({
              model: modelId,
              store: false,
              stream: true,
              instructions: expect.any(String),
            });
            expect(body).not.toHaveProperty("max_output_tokens");
          }
          bodies.push(body);
          const index = bodies.length;
          const rejected =
            compactRoute === "reject-upload"
              ? dataUrl
              : compactRoute === "reject-read"
                ? mp3DataUrl
                : undefined;
          if (rejected && JSON.stringify(body.input).includes(rejected)) {
            return Response.json(
              {
                error: {
                  type: "invalid_request_error",
                  code: "invalid_audio",
                  message: "Invalid recording",
                },
              },
              { status: 400 },
            );
          }
          return createAudioFixtureResponse({
            stream: body.stream === true,
            index: compactRoute === "reject-upload" ? 1 : index,
            modelId,
            callId,
            readPath,
          });
        },
      });
      const options = { reasoningLevel: "disabled", maxOutputTokens: 4096 };
      const selection = { providerId, modelId, options };
      const model = adapter.createModel({
        ...selection,
        modelConfig: config.config,
        providerConfig: provider.config,
      });
      const gatewaySelection = { ...selection, providerId: gatewayId };
      const gatewayModel = adapter.createModel({
        ...gatewaySelection,
        modelConfig: config.config,
        providerConfig: gateway.config,
      });
      let eventStore = createInMemorySessionEventStore();
      const createRuntime = () =>
        new AgentRuntime(
          sessionId,
          {
            mode: "yolo",
            modelSelection: selection,
            modelStreaming: streaming,
            workingDirectory: root,
          },
          {
            artifactStore: createNodeToolArtifactStore({ rootDir: join(root, "artifacts") }),
            eventStore,
            fileSystemPort: createNodeFileSystemAdapter(),
            modelFactory: ({ selection }) =>
              selection.providerId === gatewayId ? gatewayModel : model,
            ...(codex
              ? {
                  providerRuntimeHeadersPort: {
                    shouldRefreshBeforeModelRequest: (request) => request.providerId === providerId,
                    async refreshBeforeModelRequest(request) {
                      expect(request.codexAccountId).toBe(accountId);
                      return {
                        headersApplied: true,
                        requestAuth: {
                          apiKey: "codex-audio-fixture-token",
                          headers: { "ChatGPT-Account-Id": "codex-audio-fixture-workspace" },
                        },
                      };
                    },
                  },
                }
              : {}),
            sessionStore,
          },
        );
      let runtime = createRuntime();

      try {
        await Promise.all([writeFile(filePath, wave), writeFile(readPath, mp3)]);
        const attachments = await mapAttachmentRefsToTurnAttachments({} as never, [
          { ref: filePath, fileName, mime: "audio/wav", bytes: wave.length },
        ]);
        if (compactRoute === "reject-upload" || compactRoute === "reject-read") {
          const fromRead = compactRoute === "reject-read";
          if (fromRead) await runtime.executeTurn("Listen to the attached recording.", attachments);
          const turn = fromRead
            ? runtime.executeTurn("Use Read on from-read.mp3 in the workspace.")
            : runtime.executeTurn("Listen to the attached recording.", attachments);
          await expect(turn).rejects.toThrow();
          const rejected = fromRead ? mp3DataUrl : dataUrl;
          expect(JSON.stringify(bodies.at(-1)).includes(rejected)).toBe(true);
          const assertRecovery = () => {
            const request = JSON.stringify(bodies.at(-1)?.input);
            expect(request.includes(rejected)).toBe(false);
            expect(request).toContain("Audio rejected");
            if (fromRead) {
              expect(request).toContain(callId);
              expect(request.includes(dataUrl)).toBe(true);
            }
          };
          await runtime.executeTurn("Continue in text.");
          assertRecovery();
          runtime.beginShutdown();
          sessionStore.close();
          sessionStore = await createSqliteSessionStore({ dbPath });
          eventStore = createInMemorySessionEventStore();
          runtime = createRuntime();
          await runtime.resumeFromStore();
          await runtime.executeTurn("After restart.");
          assertRecovery();
          const replacement = Buffer.from(wave);
          replacement[replacement.length - 1] = 1;
          await writeFile(filePath, replacement);
          await runtime.executeTurn("Try this recording instead.", attachments);
          expect(JSON.stringify(bodies.at(-1)?.input)).toContain(replacement.toString("base64"));
          return;
        }
        await runtime.executeTurn("Listen to the attached recording.", attachments);
        expect(bodies[0]?.input).toContainEqual(
          expect.objectContaining({
            role: "user",
            content: expect.arrayContaining([{ type: "input_audio", audio_url: dataUrl }]),
          }),
        );
        const firstTurnEvents = await eventStore.getEvents(sessionId);
        await runtime.executeTurn("Use Read on from-read.mp3 in the workspace.");
        expect(targets).toEqual(Array(3).fill(`${officialUrl}/responses`));
        expect(JSON.stringify(bodies[1])).not.toContain(mp3DataUrl);
        const expectReadAudio = (input: Array<Record<string, unknown>>) => {
          const toolResultIndex = input.findIndex(
            (item) => item.type === "function_call_output" && item.call_id === callId,
          );
          expect(toolResultIndex).toBeGreaterThanOrEqual(0);
          expect(JSON.stringify(input.slice(0, toolResultIndex + 1))).not.toContain(mp3DataUrl);
          expect(input[toolResultIndex + 1]).toMatchObject({
            role: "user",
            content: expect.arrayContaining([{ type: "input_audio", audio_url: mp3DataUrl }]),
          });
        };
        expectReadAudio(bodies[2]!.input);
        const persisted = await sessionStore.messages({ sessionID: sessionId });
        expect(
          persisted.filter(({ info }) => info.role === "user" && !info.synthetic),
        ).toHaveLength(2);
        const liveEvents = await eventStore.getEvents(sessionId);
        const coldEvents = mergeColdConversationEvents({
          memoryEvents: [],
          messages: persisted,
          sessionId,
        }).events;
        const publisher = new ConversationTopicPublisher(sessionId, "audio-live");
        for (const event of firstTurnEvents) publisher.ingest(event);
        const desktop = publisher.subscribe({
          connectionId: "desktop",
          deliveryProfile: "continuous",
        });
        const mobile = publisher.subscribe({
          connectionId: "mobile",
          deliveryProfile: "replayable",
        });
        for (const event of liveEvents.slice(firstTurnEvents.length)) publisher.ingest(event);
        const desktopFrame = publisher.flush(desktop.ack.subscriptionId);
        const reconnect = publisher.subscribe({
          connectionId: "mobile",
          deliveryProfile: "replayable",
          base: { logEpoch: mobile.ack.logEpoch, seq: mobile.frame!.toSeq },
        });
        expect(desktopFrame?.payload.kind).toBe("deltas");
        expect(reconnect.ack.mode).toBe("resume");
        expect(reconnect.frame?.payload.kind).toBe("deltas");
        const coldPublisher = new ConversationTopicPublisher(sessionId, "audio-cold");
        for (const event of coldEvents) coldPublisher.ingest(event);
        const coldFrame = coldPublisher.subscribe({
          connectionId: "mobile",
          deliveryProfile: "replayable",
        }).frame;
        expect(coldFrame?.payload.kind).toBe("snapshot");
        expect(JSON.stringify(coldFrame)).toContain(fileName);
        const projections = {
          persisted,
          liveEvents,
          coldEvents,
          desktopFrame,
          mobileResume: reconnect.frame,
          coldFrame,
        };
        for (const [name, projection] of Object.entries(projections)) {
          const serialized = JSON.stringify(projection);
          expect(serialized.includes(wave.toString("base64")), `${name} contains WAV bytes`).toBe(
            false,
          );
          expect(serialized.includes(mp3.toString("base64")), `${name} contains MP3 bytes`).toBe(
            false,
          );
        }
        expect(JSON.stringify(coldEvents)).toContain(fileName);

        runtime.beginShutdown();
        sessionStore.close();
        await Promise.all([rm(filePath), rm(readPath)]);
        sessionStore = await createSqliteSessionStore({ dbPath });
        eventStore = createInMemorySessionEventStore();
        runtime = createRuntime();
        await runtime.resumeFromStore();
        await runtime.executeTurn("Continue with both recordings after cold restore.");
        expect(bodies[3]?.input).toContainEqual(
          expect.objectContaining({
            role: "user",
            content: expect.arrayContaining([{ type: "input_audio", audio_url: dataUrl }]),
          }),
        );
        expectReadAudio(bodies[3]!.input);

        await runtime.executeTurn("Continue without native audio support.", [], {
          executionSelection: gatewaySelection,
        });
        expect(targets.at(-1)).toBe(`${gatewayUrl}/responses`);
        const unsupported = JSON.stringify(bodies[4]);
        expect(unsupported).not.toContain("data:audio/");
        expect(unsupported).toContain("does not support audio input");

        const compactSelection = compactRoute === "active" ? selection : gatewaySelection;
        await runtime.executeTurn("/compact", [], { executionSelection: compactSelection });
        expect(targets.at(-1)).toBe(
          `${compactRoute === "active" ? officialUrl : gatewayUrl}/responses`,
        );
        const compact = JSON.stringify(bodies[5]);
        expect(compact).toContain("create a detailed summary");
        if (compactRoute === "active") {
          expect(compact.includes(dataUrl)).toBe(true);
          expectReadAudio(bodies[5]!.input);
        } else {
          expect(compact).not.toContain("data:audio/");
          expect(compact).toContain("does not support audio input");
        }
        const compactEvents = await eventStore.getEvents(sessionId);
        expect(JSON.stringify(compactEvents).includes(dataUrl)).toBe(false);
        expect(JSON.stringify(compactEvents).includes(mp3DataUrl)).toBe(false);
      } finally {
        runtime.beginShutdown();
        sessionStore.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

function createAudioFixtureResponse(input: {
  stream: boolean;
  index: number;
  modelId: string;
  callId: string;
  readPath: string;
}): Response {
  const isRead = input.index === 2;
  const id = isRead ? "fc_audio" : `msg_audio_${input.index}`;
  const args = JSON.stringify({ file_path: input.readPath });
  const item = isRead
    ? {
        id,
        type: "function_call",
        status: "completed",
        call_id: input.callId,
        name: "Read",
        arguments: args,
      }
    : {
        id,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "done", annotations: [] }],
      };
  const response = {
    id: `resp_audio_${input.index}`,
    object: "response",
    created_at: 1,
    status: "completed",
    model: input.modelId,
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  if (!input.stream) return Response.json(response);
  const frames = [
    { type: "response.created", response },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: isRead ? { ...item, arguments: "" } : item,
    },
    isRead
      ? {
          type: "response.function_call_arguments.delta",
          item_id: id,
          output_index: 0,
          delta: args,
        }
      : { type: "response.output_text.delta", item_id: id, delta: "done" },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

const pdfDocumentPort: PdfDocumentPort = {
  async getPageCount() {
    return 1;
  },
  async renderPages() {
    throw new Error("PDF page rendering is not used by the raw PDF model-switch fixture");
  },
};

function createModelSwitcher(input: {
  providerRegistry: ProviderRegistry;
  root: string;
  runtime: AgentRuntime;
  sessionId: ReturnType<typeof createSessionId>;
  sessionStore: Awaited<ReturnType<typeof createSqliteSessionStore>>;
}) {
  return createSessionFacade({
    configResult: {
      config: DefaultRuntimeConfig,
      configPort: {} as never,
      sources: {} as never,
    },
    getConfiguredMcpServers: () => ({}),
    executionPort: {} as never,
    logger: { info() {} } as never,
    loggerFactory: {} as never,
    providerRegistry: input.providerRegistry,
    ownsExecutionPort: false,
    ownsMcpPort: false,
    ownsSessionStore: false,
    prepareResume: async () => {},
    prepareUserExecutionBoundary: async () => {},
    projectID: createProjectId("read-pdf-model-switch-e2e"),
    resolveUiLocale: () => "en-US",
    runtime: input.runtime,
    sessionId: input.sessionId,
    sessionStore: input.sessionStore,
    traceContext: createRootTraceContext({ sessionId: input.sessionId }),
    untrustedProjectMcpServers: new Set(),
    workingDirectory: input.root,
  });
}

async function startChatCaptureServer(pdfPath: string): Promise<{
  baseURL: string;
  bodies: Record<string, unknown>[];
  server: Server;
}> {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    let rawBody = "";
    for await (const chunk of request) rawBody += chunk.toString();
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    bodies.push(body);
    const firstRequest = bodies.length === 1;
    const requestedModel = typeof body.model === "string" ? body.model : "pdf-model-switch";
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: firstRequest ? "tool_calls" : "stop",
            index: 0,
            message: firstRequest
              ? {
                  content: null,
                  role: "assistant",
                  tool_calls: [
                    {
                      function: {
                        arguments: JSON.stringify({ file_path: pdfPath }),
                        name: "Read",
                      },
                      id: "read-pdf-model-switch",
                      type: "function",
                    },
                  ],
                }
              : { content: "done", role: "assistant" },
          },
        ],
        created: 0,
        id: `chatcmpl-read-pdf-switch-${bodies.length}`,
        model: requestedModel,
        object: "chat.completion",
        usage: { completion_tokens: 1, prompt_tokens: 1, total_tokens: 2 },
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("capture server has no port");
  return { baseURL: `http://127.0.0.1:${address.port}`, bodies, server };
}

function expectPdfVisibility(
  body: Record<string, unknown>,
  model: ModelRef,
  visible: boolean,
): void {
  expect(body.model).toBe(String(model.modelId));
  const serialized = JSON.stringify(body);
  const pdfBase64 = PDF_BYTES.toString("base64");
  if (visible) {
    expect(serialized).toContain(pdfBase64);
    expect(serialized).toContain("application/pdf");
    expect(serialized).not.toContain(PDF_OMITTED_TEXT);
    return;
  }
  expect(serialized).not.toContain(pdfBase64);
  expect(serialized).toContain(PDF_OMITTED_TEXT);
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { createCodexResponsesFetch } from "../src/model/codex-subscription/index.js";
import {
  AiSdkModelExecution,
  supportsOpenAiAstraAudioRoute,
} from "../src/model/model-execution.js";
import {
  completeNewModelSelection,
  createRegistryModelConfig,
  extractManualModelConfig,
  ModelConfig,
  ModelConfigRules,
  parseProviderConfig,
  parseZCodeBuiltinModelConfigRules,
  withCodexSubscriptionDefaults,
  serializeRegistryProviderConfig,
  type RegistryProviderConfig,
} from "@zcode/provider";
import { generateText } from "ai";

const codexEndpoint = "https://chatgpt.com/backend-api/codex";
const astra = { providerId: "personal-codex", modelId: "gpt-6.2-astra" };
const efforts = ["low", "medium", "high", "xhigh", "max"];
async function readModelRules(filename: string) {
  const url = new URL(`../../../../../config/provider/${filename}`, import.meta.url);
  return withCodexSubscriptionDefaults(
    parseZCodeBuiltinModelConfigRules(
      JSON.parse(await readFile(url, "utf8")).config.modelConfigRules,
    ),
  );
}

describe("Codex subscription recommendations", () => {
  it.each(["zcode-builtin.json", "zcode-builtin.test.json"])(
    "%s resolves subscription defaults below personal settings",
    async (filename) => {
      const rules = await readModelRules(filename);
      const input = { ...astra, apiType: "openai-responses", baseUrl: codexEndpoint };
      // 旧版同步只留下 enabled，推荐字段必须在实际规则合成时补齐。
      const personal = ModelConfigRules.empty().setExact(
        astra.providerId,
        astra.modelId,
        new ModelConfig({ enabled: true }),
        true,
      );
      const resolved = ModelConfigRules.composeEffective(rules, personal);
      for (const [modelId, contextWindow] of [
        ["gpt-6.2-astra", 258400],
        ["gpt-6.2-sol", 475000],
        ["gpt-6.1-sol", 475000],
        ["gpt-6.1-terra", 475000],
        ["gpt-6-astra", 258400],
        ["gpt-6-sol", 258400],
        ["gpt-5.6-sol", 258400],
        ["gpt-5.6-terra", 258400],
        ["gpt-6-luna", 258400],
        ["gpt-5.6-luna", 258400],
        ["gpt-reserve", 258400],
        ["codex-auto-review", 258400],
      ] as const) {
        const result = createRegistryModelConfig(resolved.resolve({ ...input, modelId }));
        if (!result.ok) throw Error(JSON.stringify(result.issues));
        const { config } = result;
        expect(config.properties.contextWindow).toBe(contextWindow);
        expect(config.properties.inputFormat.toJSON()).toEqual({
          supportsText: true,
          supportsImage: true,
          supportsVideo: false,
          supportsAudio: false,
          supportsPdf: false,
        });
        expect(config.optionSpecs.reasoningLevel.values).toEqual(efforts);
        const registry = {
          providers: [{ providerId: astra.providerId, models: [{ modelId, config }] }],
        };
        expect(
          completeNewModelSelection(registry, { providerId: astra.providerId, modelId })?.options
            ?.reasoningLevel,
        ).toBe("max");
      }

      const manual = extractManualModelConfig(resolved.resolve(input).toJSON());
      const override = ModelConfig.fromData({
        ...manual,
        enabled: false,
        properties: {
          ...manual.properties,
          contextWindow: 96000,
          inputFormat: { ...manual.properties.inputFormat, supportsImage: false },
        },
      });
      const customized = ModelConfigRules.composeEffective(
        rules,
        personal.setExact(astra.providerId, astra.modelId, override, false),
      );
      expect(customized.resolve(input).toJSON()).toMatchObject({
        enabled: false,
        properties: { contextWindow: 96000, inputFormat: { supportsImage: false } },
      });
      const api = resolved.resolve({ ...input, baseUrl: "https://api.openai.com/v1" });
      expect(api.properties?.contextWindow).not.toBe(258400);
    },
  );
});

describe("Codex Astra audio capability", () => {
  const modelId = "gpt-6.3-astra";

  it.each(["zcode-builtin.json", "zcode-builtin.test.json"])(
    "%s recommends audio on the Codex site and retains the personal override",
    async (filename) => {
      const builtin = await readModelRules(filename);
      const input = { ...astra, modelId, apiType: "openai-responses", baseUrl: codexEndpoint };
      const personal = ModelConfigRules.empty().setExact(
        input.providerId,
        input.modelId,
        new ModelConfig({ enabled: true }),
        true,
      );
      const effective = ModelConfigRules.composeEffective(builtin, personal);
      expect(effective.resolve(input).toJSON()).toMatchObject({
        enabled: true,
        properties: { inputFormat: { supportsAudio: true } },
      });
      const overridden = ModelConfigRules.composeEffective(
        builtin,
        personal.setExact(
          input.providerId,
          input.modelId,
          ModelConfig.fromData({ properties: { inputFormat: { supportsAudio: false } } }),
        ),
      );
      expect(overridden.resolve(input).toJSON().properties?.inputFormat?.supportsAudio).toBe(false);
      expect(
        effective.resolve({ ...input, modelId: astra.modelId }).toJSON().properties?.inputFormat
          ?.supportsAudio,
      ).toBe(false);
    },
  );

  it.each([
    ["codex-account", "openai-responses", codexEndpoint, modelId, true],
    ["codex-account", "openai-responses", codexEndpoint, "gpt-6.2-astra", false],
    ["codex-account", "openai-responses", codexEndpoint, `vendor/${modelId}`, false],
    ["codex-account", "openai-responses", "https://api.openai.com/v1", modelId, false],
    [
      "codex-account",
      "openai-responses",
      "https://chatgpt.com.example.test/backend-api/codex",
      modelId,
      false,
    ],
    ["codex-account", "openai-chat-completions", codexEndpoint, modelId, false],
    ["api-key", "openai-responses", codexEndpoint, modelId, false],
    ["api-key", "openai-responses", "https://api.openai.com/v1/", modelId, true],
  ] as const)("gates %s %s %s %s by the exact route", (accessType, type, baseUrl, id, allowed) => {
    const access =
      accessType === "codex-account"
        ? { type: accessType, accountId: "test-account" }
        : { type: accessType, apiKey: "test-key" };
    const provider = parseProviderConfig({
      group: "standard-personal",
      access,
      api: { type, baseUrl },
    }) as RegistryProviderConfig;
    expect(supportsOpenAiAstraAudioRoute(provider, id)).toBe(allowed);
  });
});

describe("Codex subscription transport", () => {
  it("normalizes Responses fields while retaining tools, input and cancellation", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("stream"));
    const controller = new AbortController();
    await createCodexResponsesFetch(fetch)("https://chatgpt.com/backend-api/codex/responses", {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: "Bearer synthetic-test-token" },
      body: JSON.stringify({
        model: "gpt-test",
        input: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", name: "example", parameters: { type: "object" } }],
        max_output_tokens: 100,
        temperature: 0.7,
        store: true,
        stream: true,
      }),
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(init?.signal).toBe(controller.signal);
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "gpt-test",
      input: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", name: "example", parameters: { type: "object" } }],
      store: false,
      stream: true,
      instructions: "",
      include: ["reasoning.encrypted_content"],
    });
  });

  it("rejects custom endpoints before sending subscription credentials", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(
      createCodexResponsesFetch(fetch)("https://example.test/responses", { body: "{}" }),
    ).rejects.toThrow("endpoint");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, "max"],
    ["text/plain", "low"],
    ["Text/Event-Stream", "medium"],
    ["text/event-stream", "xhigh"],
  ] as const)(
    "handles response Content-Type %s with an image and selected effort %s",
    async (contentType, reasoningLevel) => {
      const terminal = {
        id: "response-test",
        created_at: 1,
        model: astra.modelId,
        status: "completed",
        output: [
          {
            id: "message-test",
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "done", annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      const transport = vi.fn<typeof globalThis.fetch>(
        async () =>
          new Response(
            new TextEncoder().encode(
              `event: response.completed\r\ndata: ${JSON.stringify({ type: "response.completed", response: terminal })}\r\n\r\n`,
            ),
            { headers: contentType ? { "content-type": contentType } : {} },
          ),
      );
      const routing = { resolve: vi.fn(), invalidate: vi.fn() };
      const execution = new AiSdkModelExecution(
        { env: {}, endpointRoutingPort: routing as never },
        { transport },
      );
      const providerConfig = parseProviderConfig({
        group: "standard-personal",
        access: { type: "codex-account", accountId: "account-test" },
        api: { type: "openai-responses", baseUrl: "https://chatgpt.com/backend-api/codex" },
      }) as RegistryProviderConfig;
      expect(providerConfig.validateComplete()).toEqual([]);
      expect(serializeRegistryProviderConfig(providerConfig).access).toEqual({
        type: "codex-account",
        accountId: "account-test",
      });
      const rules = await readModelRules("zcode-builtin.json");
      const config = createRegistryModelConfig(
        rules.resolve({ ...astra, apiType: "openai-responses", baseUrl: codexEndpoint }),
      );
      if (!config.ok) throw Error(JSON.stringify(config.issues));
      const bound = execution.bindModel({
        providerId: "codex-test",
        modelId: astra.modelId,
        providerConfig,
        supportsJsonSchemaOutput: false,
        optionSpecs: {
          reasoningLevel: config.config.optionSpecs.reasoningLevel,
          maxOutputTokens: config.config.optionSpecs.maxOutputTokens,
        },
      });
      const image = await readFile(
        new URL("../../../../../config/provider/regression/fixtures/color.png", import.meta.url),
      );
      const resolved = bound.resolveRequest({
        options: { maxOutputTokens: 500, reasoningLevel },
        requestAuth: {
          apiKey: "synthetic-ephemeral-token",
          headers: { "ChatGPT-Account-Id": "test-workspace" },
        },
      });
      const result = await generateText({
        model: resolved.model,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "hello" },
              { type: "image", image, mediaType: "image/png" },
            ],
          },
        ],
        providerOptions: resolved.providerOptions as never,
      });
      expect(result.text).toBe("done");
      const [url, init] = transport.mock.calls[0]!;
      expect(String(url)).toBe("https://chatgpt.com/backend-api/codex/responses");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer synthetic-ephemeral-token",
      );
      expect(JSON.parse(String(init?.body))).not.toHaveProperty("max_output_tokens");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: astra.modelId,
        store: false,
        stream: true,
        reasoning: { effort: reasoningLevel },
        input: [
          {
            role: "user",
            content: [
              { type: "input_text" },
              {
                type: "input_image",
                image_url: `data:image/png;base64,${image.toString("base64")}`,
              },
            ],
          },
        ],
      });
      expect(routing.resolve).not.toHaveBeenCalled();
      expect(resolved.providerOptions).toMatchObject({ openai: { store: false } });
    },
  );

  it.each(["completed", "incomplete"])(
    "extracts a fragmented %s terminal response without MIME headers",
    async (status) => {
      const terminal = { id: "response-test", status, output: [] };
      const events = `event: response.${status}\r\ndata: ${JSON.stringify({ type: `response.${status}`, response: terminal })}\r\n\r\n`;
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          // 每字节切块覆盖 CRLF、JSON token 的网络分片；终态后不关闭，验证主动释放连接。
          for (const byte of new TextEncoder().encode(events))
            controller.enqueue(Uint8Array.of(byte));
        },
        cancel,
      });
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(body));
      const result = await createCodexResponsesFetch(fetch)(
        "https://chatgpt.com/backend-api/codex/responses",
        { body: '{"stream":false}' },
      );
      expect(result.headers.get("content-type")).toBe("application/json");
      expect(await result.json()).toEqual(terminal);
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("passes through HTTP errors and headerless streaming calls without consuming their bodies", async () => {
    const failed = new Response('{"error":{"message":"Unauthorized"}}', { status: 401 });
    const streaming = new Response(new ReadableStream());
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(streaming);
    const wrapped = createCodexResponsesFetch(fetch);
    expect(await wrapped("https://chatgpt.com/backend-api/codex/responses", { body: "{}" })).toBe(
      failed,
    );
    expect(
      await wrapped("https://chatgpt.com/backend-api/codex/responses", { body: '{"stream":true}' }),
    ).toBe(streaming);
    expect(failed.bodyUsed).toBe(false);
    expect(streaming.bodyUsed).toBe(false);
    await streaming.body!.cancel();
  });

  it("propagates cancellation while awaiting a non-streaming terminal response without retrying", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Cancelled", "AbortError");
    let body: ReadableStream<Uint8Array>;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      body = new ReadableStream<Uint8Array>({
        start(stream) {
          init?.signal?.addEventListener("abort", () => stream.error(init.signal!.reason), {
            once: true,
          });
          stream.enqueue(
            new TextEncoder().encode(
              'event: response.created\ndata: {"type":"response.created"}\n\n',
            ),
          );
          queueMicrotask(() => controller.abort(reason));
        },
      });
      return new Response(body);
    });
    await expect(
      createCodexResponsesFetch(fetch)("https://chatgpt.com/backend-api/codex/responses", {
        body: "{}",
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(fetch).toHaveBeenCalledOnce();
    expect(body!.locked).toBe(false);
  });

  it("rejects incomplete non-stream SSE and preserves streaming tool events", async () => {
    const events =
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","item":{"type":"function_call","name":"read"}}\n\n';
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response(events, { headers: { "content-type": "text/event-stream" } }),
    );
    const wrapped = createCodexResponsesFetch(fetch);
    const stream = await wrapped("https://chatgpt.com/backend-api/codex/responses", {
      body: '{"stream":true}',
    });
    expect(await stream.text()).toBe(events);
    await expect(
      wrapped("https://chatgpt.com/backend-api/codex/responses", { body: '{"stream":false}' }),
    ).rejects.toThrow("terminal event");
  });
});

import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodePersonalProviderConfigRepository } from "@zcode/provider-node";
import {
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_COMPOSER,
  testId,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionSafely } from "#e2e/helpers/e2e-electron-reload";
import { seedPersonalProviderConfig } from "#e2e/helpers/model-provider-restart-config";
import {
  startE2ENetworkCaptureProxy,
  type E2ENetworkCaptureArtifact,
} from "#e2e/helpers/network-capture-proxy";
import {
  selectUpstreamProviderModelById,
  waitForUpstreamModelSelected,
} from "#e2e/helpers/upstream-provider";
import {
  getV4ComposerAttachments,
  pickV4ComposerFiles,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4RowAttachments,
} from "#e2e/helpers/v4-conversation";

const MODEL = "gpt-6.3-astra";
const PROVIDER = { providerId: "e2e-astra-audio", providerName: "Astra Audio E2E" };
const CODEX_EMAIL = "astra-audio@example.test";
const CODEX_WORKSPACE = "codex-audio-workspace";
const RESPONSES = {
  "API Key": { host: "api.openai.com", path: "/v1/responses" },
  Codex: { host: "chatgpt.com", path: "/backend-api/codex/responses" },
};
const ATTACHED = "E2E_ASTRA_AUDIO_ATTACHED";
const READ = "E2E_ASTRA_AUDIO_READ";
const COLD = "E2E_ASTRA_AUDIO_COLD";
const CALL_ID = "call_e2e_read_audio";
const WAV = Buffer.from(
  "524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000",
  "hex",
);

type ResponsesInput = Array<{
  type?: string;
  role?: string;
  call_id?: string;
  content?: Array<{ type?: string; text?: string; audio_url?: string }>;
}>;
type ResponsesBody = { input?: ResponsesInput; model?: string; stream?: boolean; store?: boolean };
type AudioRoute = keyof typeof RESPONSES;

describe("GPT-6.3 Astra 原始音频", () => {
  after(clearAppData);

  for (const [caseId, route] of [
    ["AU01/AU02", "API Key"],
    ["AU04", "Codex"],
  ] as const) {
    it(`${caseId}：${route} 选取 WAV、通过 Read 打开 MP3，删除源文件后冷恢复`, async function () {
      this.timeout(300_000);
      await verifyAstraAudio(route);
    });
  }
});

async function verifyAstraAudio(route: AudioRoute) {
  if (process.env.E2E_PROVIDER_HTTP_MODE !== "replay") {
    throw new Error("音频用例只允许本地 replay；请设置 E2E_PROVIDER_REPLAY_FIXTURE_PATH。");
  }
  await prepareV4ConversationE2E({ skipProvider: true });
  const paths = getE2EAppDataPaths();
  const codex = route === "Codex";
  const responses = RESPONSES[route];
  const responsesUrl = `https://${responses.host}${responses.path}`;
  const root = join(paths.workspace, ".zcode-e2e", codex ? "codex-audio" : "astra-audio");
  const artifactDir = process.env.ZCODE_E2E_ARTIFACT_DIR ?? join(process.cwd(), ".e2e-artifacts");
  const capturePath = join(artifactDir, codex ? "codex-audio-wire.json" : "astra-audio-wire.json");
  const wavPath = join(root, "attached.wav");
  const mp3Path = join(root, "from-read.mp3");
  const mp3 = await readFile(
    join(process.cwd(), "../ui/src/assets/notification-sounds/task-notification-pop.mp3"),
  );
  const wavData = `data:audio/wav;base64,${WAV.toString("base64")}`;
  const inlineWav = Buffer.from(WAV);
  inlineWav[inlineWav.length - 1] = 1;
  const attachedUrls = [wavData, `data:audio/wav;base64,${inlineWav.toString("base64")}`];
  const mp3Data = `data:audio/mpeg;base64,${mp3.toString("base64")}`;
  await mkdir(root, { recursive: true });
  await Promise.all([writeFile(wavPath, WAV), writeFile(mp3Path, mp3)]);

  // 必须保留官方 URL 才命中原生音频分支；未匹配的请求不转发至真实上游。
  const proxy = await startE2ENetworkCaptureProxy({
    artifactPath: capturePath,
    caDir: join(paths.homeDir, "astra-audio-ca"),
    rejectUnmatchedRequests: true,
    responseMocks: [
      ...(codex ? codexAccountMocks() : []),
      {
        ...responses,
        method: "POST",
        headers: (raw) => ({
          "content-type": (JSON.parse(raw) as ResponsesBody).stream
            ? "text/event-stream"
            : "application/json",
        }),
        body: (raw) => responsesFixture(JSON.parse(raw) as ResponsesBody, mp3Path),
      },
    ],
  });
  try {
    await reloadElectronSessionSafely(browser, {
      afterElectronProcessExit: async () => {
        await seedSettings({
          httpProxy: proxy.proxyUrl,
          httpProxyCaCertPath: proxy.caCertPath,
          httpProxyNoProxy: "localhost,127.0.0.1,::1",
        });
        if (!codex) {
          await seedPersonalProviderConfig(paths.configFile, {
            id: PROVIDER.providerId,
            label: PROVIDER.providerName,
            apiFormat: "openai-responses",
            baseURL: "https://api.openai.com/v1",
            apiKey: "e2e-astra-audio-only",
            models: [{ id: MODEL, inputModalities: ["text", "audio"] }],
          });
        }
      },
    });
    await prepareV4ConversationE2E({ skipProvider: true });
    const provider = codex ? await syncFixtureCodexAccount(paths.configFile) : PROVIDER;
    await selectUpstreamProviderModelById(MODEL, { ...provider, includePlainModelFallback: false });
    await waitForUpstreamModelSelected(MODEL, { ...provider, includePlainModelFallback: false });

    await closeComposerModelPicker();
    await pickV4ComposerFiles([wavPath]);
    await browser.waitUntil(
      async () =>
        (await getV4ComposerAttachments()).some(
          (item) => item.text.includes("attached.wav") && item.uploadStatus === "ready",
        ),
      { timeout: 30_000, timeoutMsg: "WAV 附件未就绪" },
    );
    // 浏览器 File 没有 Electron 磁盘路径，必须经过真实预传才能拿到可发送的引用。
    await browser.execute(
      (selector, bytes) => {
        const input = document.querySelector<HTMLInputElement>(selector);
        if (!input) throw new Error("未找到附件输入框");
        const files = new DataTransfer();
        files.items.add(new File([Uint8Array.from(bytes)], "inline.wav", { type: "audio/x-wav" }));
        input.files = files.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      },
      `[data-testid="${TID_V4_COMPOSER}"] input[type="file"]`,
      Array.from(inlineWav),
    );
    await browser.waitUntil(
      async () =>
        (await getV4ComposerAttachments()).some(
          (item) => item.text.includes("inline.wav") && item.uploadStatus === "ready",
        ),
      { timeout: 30_000, timeoutMsg: "无路径 WAV 附件预传未完成" },
    );
    await sendV4Prompt(`${ATTACHED}: Listen to the attached recordings.`);
    await waitForV4AssistantMessageContaining(`${ATTACHED}_OK`, 60_000);
    const first = await waitForV4Pane(
      (pane) => Boolean(pane.sessionId && pane.sessionId !== "draft") && !pane.canStop,
      "附件首轮未结束",
    );
    expect(await waitForV4RowAttachments(60_000, ["attached.wav", "inline.wav"])).toContain(
      "attached.wav",
    );
    const attached = await waitForWire(capturePath, responsesUrl, ATTACHED, false);
    expect(audioUrls(attached)).toEqual(attachedUrls);

    await sendV4Prompt(`${READ}: Use Read on the workspace file from-read.mp3.`);
    await waitForV4AssistantMessageContaining(`${READ}_OK`, 60_000);
    await waitForV4Pane((pane) => !pane.canStop, "Read 轮次未结束");
    const read = await waitForWire(capturePath, responsesUrl, READ, false);
    expect(audioUrls(read)).toEqual(attachedUrls);
    const followup = await waitForWire(capturePath, responsesUrl, READ, true);
    const outputIndex = followup.findIndex(isReadOutput);
    expect(outputIndex).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(followup[outputIndex]).includes(mp3.toString("base64"))).toBe(false);
    expect(audioUrls(followup.slice(outputIndex + 1, outputIndex + 2))).toEqual([mp3Data]);

    await Promise.all([unlink(wavPath), unlink(mp3Path)]);
    await reloadElectronSessionSafely(browser);
    await selectV4TaskById(first.sessionId!);
    await sendV4Prompt(`${COLD}: Continue with the recordings.`);
    await waitForV4AssistantMessageContaining(`${COLD}_OK`, 60_000);
    const cold = await waitForWire(capturePath, responsesUrl, COLD, true);
    expect(audioUrls(cold)).toEqual([...attachedUrls, mp3Data]);
  } finally {
    await proxy.stop();
  }
}

async function closeComposerModelPicker() {
  const selector = `[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`;
  // 回放中仅发出 Escape 后附件按钮未获得焦点。模态菜单若仍打开，用原触发器关闭，
  // 并确认面板已经卸载；模型已选中不代表菜单已释放焦点和指针。
  await browser.execute((triggerSelector) => {
    const trigger = document.querySelector<HTMLButtonElement>(triggerSelector);
    if (trigger?.getAttribute("aria-expanded") === "true") trigger.click();
  }, selector);
  await browser.waitUntil(
    () =>
      browser.execute(
        (triggerSelector) =>
          document.querySelector(triggerSelector)?.getAttribute("aria-expanded") === "false" &&
          !document.querySelector('[data-testid="composer-model-panel"]'),
        selector,
      ),
    { timeout: 10_000, timeoutMsg: "模型菜单未关闭，不能打开附件菜单" },
  );
}

function codexAccountMocks() {
  const json = (host: string, method: string, path: string, body: unknown) => ({
    host,
    method,
    path,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
  const claims = Buffer.from(
    JSON.stringify({
      sub: "astra-audio-fixture",
      email: CODEX_EMAIL,
      "https://api.openai.com/auth": { chatgpt_account_id: CODEX_WORKSPACE },
    }),
  ).toString("base64url");
  return [
    json("auth.openai.com", "POST", "/api/accounts/deviceauth/usercode", {
      device_auth_id: "astra-audio-device",
      user_code: "TEST-CODE",
      interval: 5,
    }),
    json("auth.openai.com", "POST", "/api/accounts/deviceauth/token", {
      authorization_code: "fixture-code",
      code_verifier: "fixture-verifier",
    }),
    json("auth.openai.com", "POST", "/oauth/token", {
      access_token: "synthetic-codex-audio-token",
      refresh_token: "synthetic-codex-audio-refresh",
      id_token: `synthetic.${claims}.signature`,
      expires_in: 3600,
    }),
    json("chatgpt.com", "GET", "/backend-api/codex/models", {
      models: [{ slug: MODEL, input_modalities: ["text", "image", "audio"] }],
    }),
    json("chatgpt.com", "GET", "/backend-api/wham/usage", { plan_type: "plus" }),
    json("registry.npmjs.org", "GET", "/@openai%2fcodex/latest", {
      name: "@openai/codex",
      version: "0.171.0",
    }),
  ];
}

async function syncFixtureCodexAccount(configFile: string) {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"));
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, "codex-subscription"));
  const login = await $('[data-testid="codex-login"]');
  await login.waitForClickable({ timeout: 30_000 });
  // 设备授权使用本地回放，不打开真实浏览器或登录页。
  const openExternal = await browser.electron.mock("shell", "openExternal");
  await openExternal.mockResolvedValue(undefined);
  try {
    await login.click();
    const connect = await $('[data-testid="codex-connect"]');
    await connect.waitForClickable({ timeout: 45_000 });
    await connect.click();
    const repository = new NodePersonalProviderConfigRepository({
      filePath: configFile,
      pollingIntervalMs: false,
    });
    try {
      const getSyncedProvider = async () =>
        (await repository.read()).providers
          .rules()
          .find(
            ({ config }) =>
              config.access?.type === "codex-account" && config.personalModelIds?.includes(MODEL),
          );
      await browser.waitUntil(async () => Boolean(await getSyncedProvider()), {
        timeout: 30_000,
        timeoutMsg: "Codex 账号没有同步 Astra 模型",
      });
      const { providerId, providerName } = (await getSyncedProvider())!;
      await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
      return { providerId, providerName: providerName ?? "Codex" };
    } finally {
      repository.dispose();
    }
  } finally {
    await browser.electron.restoreAllMocks();
  }
}

function isReadOutput(item: ResponsesInput[number]): boolean {
  return item.type === "function_call_output" && item.call_id === CALL_ID;
}

function audioUrls(input: ResponsesInput): Array<string | undefined> {
  return input.flatMap((item) =>
    (Array.isArray(item.content) ? item.content : [])
      .filter((part) => part.type === "input_audio")
      .map((part) => part.audio_url),
  );
}

function hasPrompt(input: ResponsesInput, marker: string): boolean {
  return input.some(
    (item) =>
      item.role === "user" &&
      Array.isArray(item.content) &&
      item.content.some(
        (part) => part.type === "input_text" && part.text?.startsWith(`${marker}:`),
      ),
  );
}

async function waitForWire(
  path: string,
  url: string,
  marker: string,
  afterRead: boolean,
): Promise<ResponsesInput> {
  let found: ResponsesInput | undefined;
  await browser.waitUntil(
    async () => {
      const { records } = JSON.parse(await readFile(path, "utf8")) as E2ENetworkCaptureArtifact;
      found = records
        .filter((record) => record.url === url && record.statusCode === 200)
        .map((record) => record.requestJson as ResponsesBody | undefined)
        .find(
          (body) =>
            body?.model === MODEL &&
            (url !== `https://${RESPONSES.Codex.host}${RESPONSES.Codex.path}` ||
              (body.stream === true && body.store === false)) &&
            body.input &&
            hasPrompt(body.input, marker) &&
            body.input.some(isReadOutput) === afterRead,
        )?.input;
      return found !== undefined;
    },
    { timeout: 15_000, timeoutMsg: `没有捕获 ${marker} 音频请求（afterRead=${afterRead}）` },
  );
  return found!;
}

function responsesFixture(body: ResponsesBody, mp3Path: string): string {
  const input = body.input ?? [];
  const marker = [COLD, READ, ATTACHED].find((candidate) => hasPrompt(input, candidate));
  const callRead = marker === READ && !input.some(isReadOutput);
  const args = JSON.stringify({ file_path: mp3Path });
  const id = `audio_${marker ?? "title"}_${callRead ? "call" : "reply"}`;
  const text = marker ? `${marker}_OK` : "Astra audio fixture";
  const item = callRead
    ? {
        id: `fc_${id}`,
        type: "function_call",
        status: "completed",
        call_id: CALL_ID,
        name: "Read",
        arguments: args,
      }
    : {
        id: `msg_${id}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      };
  const response = {
    id: `resp_${id}`,
    object: "response",
    created_at: 1,
    status: "completed",
    model: MODEL,
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  if (!body.stream) return JSON.stringify(response);
  const frames = [
    { type: "response.created", response },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: callRead ? { ...item, arguments: "" } : item,
    },
    callRead
      ? {
          type: "response.function_call_arguments.delta",
          item_id: item.id,
          output_index: 0,
          delta: args,
        }
      : { type: "response.output_text.delta", item_id: item.id, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
}

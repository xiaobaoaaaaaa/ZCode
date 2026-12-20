import { generateKeyPairSync } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildRelease, publishRelease, discoverChanges } from "../model-feed.mjs";
import { loadBuiltinProviderConfig } from "../builtin-provider-config.mjs";
import { downloadZCodeBuiltinRelease } from "../../packages/provider-node/src/index.js";
import {
  ModelConfigRules,
  parsePersonalModelConfigRules,
} from "../../packages/provider/src/index.js";
import { compileModelOptionMaps } from "../../packages/model-option-map/src/index.js";

const root = new URL("../../config/provider/", import.meta.url);
const [base, patch] = await Promise.all(
  ["zcode-builtin.json", "model-feed.json"].map(async (file) =>
    JSON.parse(await readFile(new URL(file, root), "utf8")),
  ),
);
const dirs = [];

it("个人版的生产安装包与独立源离线基线一致，普通版保留上游文件", async () => {
  const [personal, upstream] = await Promise.all(
    ["1", "0"].map((identity) =>
      loadBuiltinProviderConfig({
        env: { ZCODE_ENV: "production", ZCODE_PERSONAL_IDENTITY: identity },
      }),
    ),
  );
  expect(JSON.parse(personal.content)).toEqual(buildRelease(base, patch));
  expect(await readFile(personal.sourcePath, "utf8")).toBe(personal.content);
  expect(JSON.parse(upstream.content)).toEqual(base);
  expect(upstream.sourcePath).not.toBe(personal.sourcePath);
});
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it("独立发布产物经下载器校验，保留既有规则和用户自定义值", async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-feed-"));
  dirs.push(dir);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const before = JSON.stringify(base);
  const release = buildRelease(base, patch);
  expect(release.revision).toBeGreaterThan(base.revision);
  expect(
    release.config.providerConfigRules.templateRules.find((t) => t.templateId === "openai").config
      .builtinModelIds,
  ).toContain("gpt-6.3-astra");
  await publishRelease(dir, release, privateKey);
  await expect(publishRelease(dir, release, privateKey)).rejects.toThrow();
  expect(JSON.stringify(base)).toBe(before);
  const result = await downloadZCodeBuiltinRelease({
    modelFeed: {
      manifestUrl: "https://example.org/manifest.json",
      publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    },
    endpointOrigin: "https://control.example.org",
    appVersion: "test",
    platform: "test",
    request: async (url) => new Response(await readFile(join(dir, new URL(url).pathname))),
  });
  expect(result.kind).toBe("release");
  const rules = result.release.config.modelConfigRules;
  const input = { providerId: "custom", modelId: "gpt-6.3-astra", apiType: "openai-responses" };
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const official = rules.resolve({ ...input, templateId: "openai" });
  expect(official.enabled).toBe(true);
  expect(official.properties.contextWindow).toBe(1050000);
  expect(official.optionSpecs.maxOutputTokens.max).toBe(128000);
  for (const modelId of ["gpt-6-astra", "gpt-6.3-astra", "openai/gpt-6.3-astra"]) {
    const specs = rules.resolve({ ...input, modelId }).optionSpecs;
    expect(specs.reasoningLevel.values).toEqual(levels);
    const maps = compileModelOptionMaps(specs);
    for (const reasoningLevel of levels) {
      expect(maps.apply({}, { reasoningLevel, maxOutputTokens: 512 }).reasoning.effort).toBe(
        reasoningLevel,
      );
    }
  }
  expect(
    rules.resolve({ ...input, modelId: "gpt-6.3-astra-mini" }).optionSpecs.reasoningLevel.values,
  ).toEqual(["disabled", "enabled"]);
  expect(
    rules.resolve({ ...input, apiType: "anthropic-messages" }).optionSpecs.reasoningLevel.values,
  ).toEqual(["disabled", "enabled"]);
  const personal = parsePersonalModelConfigRules({
    providerModelRules: [
      {
        providerId: input.providerId,
        modelId: input.modelId,
        config: { optionSpecs: { reasoningLevel: { values: ["medium"] } } },
      },
    ],
    manualProviderModelRules: [],
  });
  expect(
    ModelConfigRules.composeEffective(rules, personal).resolve(input).optionSpecs.reasoningLevel
      .values,
  ).toEqual(["medium"]);
});

it("拒绝无效版本、未知模板、非法规则与连接配置覆盖", () => {
  for (const change of [
    { revision: base.revision },
    { members: { "missing-template": ["foo"] } },
    { modelRules: [{ modelMatch: "[", config: {} }] },
    { providerConfigRules: {} },
  ])
    expect(() => buildRelease(base, { ...patch, ...change })).toThrow();
});

it("发现报告只列出待核对的差异，不能将外部目录直接写入发布配置", () => {
  const release = buildRelease(base, patch);
  const original = JSON.stringify(release);
  const changes = discoverChanges(
    release,
    {
      openai: {
        models: {
          "new-model": { limit: { context: 100 } },
          "gpt-6.3-astra": { limit: { context: 10 } },
        },
      },
    },
    { data: [{ id: "example/unknown" }] },
  );
  expect(changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ modelId: "new-model", reason: "new" }),
      expect.objectContaining({ modelId: "example/unknown", reason: "new" }),
      expect.objectContaining({ modelId: "gpt-6.3-astra", reason: "context" }),
    ]),
  );
  expect(JSON.stringify(release)).toBe(original);
});

it("命令行生成独立密钥且不覆盖，禁止写入工作树，发布后可离线验签", async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-key-"));
  dirs.push(dir);
  const command = (args, env = {}) =>
    promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/model-feed.mjs", ...args], {
      env: { ...process.env, ZCODE_MODEL_MANIFEST_URL: "", ...env },
    });
  const keyFile = join(dir, "key");
  const { stdout } = await command(["keygen", keyFile]);
  expect(stdout).toMatch(/^ZCODE_MODEL_PUBLIC_KEY=/);
  const secret = await readFile(keyFile, "utf8");
  expect(stdout).not.toContain(secret);
  await expect(command(["keygen", keyFile])).rejects.toThrow();
  await expect(command(["keygen", "package.json"])).rejects.toThrow(/仓库外/);
  await command(["publish", dir], { ZCODE_MODEL_SIGNING_KEY: secret });
  expect(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")).revision).toBe(
    patch.revision,
  );
});

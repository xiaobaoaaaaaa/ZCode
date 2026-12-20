import { createHash, createPrivateKey, createPublicKey, generateKeyPair, sign } from "node:crypto";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  decodeZCodeBuiltinRelease,
  downloadZCodeBuiltinRelease,
  modelFeedSigningInput,
  resolveZCodeBuiltinClientPlatform,
} from "../packages/provider-node/src/index.ts";
import { createRegistryModelConfig } from "../packages/provider/src/index.ts";
import { DEFAULT_ZCODE_ENDPOINT_ORIGIN } from "@zcode/shared";

const root = resolve(import.meta.dirname, "..");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const ruleGroups = [
  "modelRules",
  "modelApiRules",
  "providerSiteRules",
  "templateModelRules",
  "builtinProviderModelRules",
];
const changesSchema = z
  .object({
    revision: z.number().int().positive(),
    members: z.record(z.string().min(1), z.array(z.string().trim().min(1))).default({}),
    ...Object.fromEntries(ruleGroups.map((group) => [group, z.array(z.unknown()).default([])])),
  })
  .strict();

function resolveTemplateModel(rules, template, modelId) {
  return rules.resolve({
    templateId: template.templateId,
    providerId: "preview",
    modelId,
    apiType: template.config.api?.type,
    baseUrl: template.config.api?.baseUrl,
  });
}

export function buildRelease(base, changes) {
  decodeZCodeBuiltinRelease(base);
  const patch = changesSchema.parse(changes);
  if (patch.revision <= base.revision) throw new Error("独立配置 revision 必须高于正式基线");
  const release = structuredClone(base);
  release.revision = patch.revision;
  const { providerConfigRules, modelConfigRules } = release.config;
  for (const [templateId, ids] of Object.entries(patch.members)) {
    const template = providerConfigRules.templateRules.find((t) => t.templateId === templateId);
    if (!template) throw new Error(`模板不存在：${templateId}`);
    template.config.builtinModelIds = [
      ...new Set([...(template.config.builtinModelIds ?? []), ...ids]),
    ];
  }
  // 型号、协议、站点与精确规则按原解析顺序叠加，不能将整份第三方目录当成供应商配置。
  for (const group of ruleGroups) modelConfigRules[group].push(...patch[group]);
  const { config } = decodeZCodeBuiltinRelease(release);
  for (const template of providerConfigRules.templateRules) {
    for (const id of template.config.builtinModelIds ?? []) {
      const model = resolveTemplateModel(config.modelConfigRules, template, id);
      if (!createRegistryModelConfig(model).ok)
        throw new Error(`模型配置不完整：${template.templateId}/${id}`);
    }
  }
  return release;
}

function publicKeyBase64(key) {
  if (key.asymmetricKeyType !== "ed25519") throw new Error("需要 Ed25519 签名密钥");
  return key.export({ format: "der", type: "spki" }).toString("base64");
}

export async function publishRelease(dir, release, privateKey) {
  const { revision } = decodeZCodeBuiltinRelease(release);
  const publicKey = publicKeyBase64(createPublicKey(privateKey));
  const body = Buffer.from(JSON.stringify(release) + "\n");
  if (body.length > 10_000_000) throw new Error("配置超过客户端下载限制");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const signature = sign(null, modelFeedSigningInput(revision, sha256), privateKey).toString(
    "base64",
  );
  const manifest = { schemaVersion: 1, revision, sha256, signature };
  const manifestPath = join(dir, "manifest.json");
  const current = await readJson(manifestPath).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (current && current.revision >= revision) throw new Error("发布版本必须递增");
  await mkdir(join(dir, "releases"), { recursive: true });
  const file = join(dir, "releases", revision + ".json");
  await writeFile(file, body, { flag: "wx" });
  const pending = manifestPath + "." + revision + ".tmp";
  await writeFile(pending, JSON.stringify(manifest) + "\n", { flag: "wx" });
  // 用客户端的真实下载器回读文件，只有验签和解码都通过才替换清单。
  const manifestUrl = "https://preview.invalid/manifest.json";
  await downloadZCodeBuiltinRelease({
    modelFeed: { manifestUrl, publicKey },
    endpointOrigin: "",
    platform: "preview",
    appVersion: "preview",
    request: async (url) =>
      new Response(await readFile(String(url) === manifestUrl ? pending : file)),
  });
  await rename(pending, manifestPath);
  return manifest;
}

export function discoverChanges(release, catalog, router) {
  const { modelConfigRules } = decodeZCodeBuiltinRelease(release).config;
  const changes = [];
  for (const template of release.config.providerConfigRules.templateRules) {
    const { templateId } = template;
    const models =
      templateId === "openrouter"
        ? (router.data ?? []).map((model) => [model.id, model.context_length])
        : Object.entries(catalog[templateId]?.models ?? {}).map(([id, model]) => [
            id,
            model.limit?.context,
          ]);
    const known = new Set(template.config.builtinModelIds);
    for (const [modelId, context] of models) {
      if (typeof modelId !== "string" || !modelId || modelId.length > 256) continue;
      if (!known.has(modelId)) {
        changes.push({ templateId, modelId, reason: "new" });
      } else if (Number.isSafeInteger(context) && context > 0) {
        const current = resolveTemplateModel(modelConfigRules, template, modelId).properties
          .contextWindow;
        if (context !== current)
          changes.push({ templateId, modelId, reason: "context", current, context });
      }
    }
  }
  return changes;
}

async function discover(base, release, file) {
  const { version } = await readJson(join(root, "package.json"));
  const get = async (url) => {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
      credentials: "omit",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const [catalog, router, upstream] = await Promise.allSettled([
    get("https://models.dev/api.json?type=all"),
    get("https://openrouter.ai/api/v1/models"),
    downloadZCodeBuiltinRelease({
      endpointOrigin: DEFAULT_ZCODE_ENDPOINT_ORIGIN,
      appVersion: version,
      platform: resolveZCodeBuiltinClientPlatform(),
      request: fetch,
    }),
  ]);
  const missing = [];
  if (!catalog.value?.openai?.models) missing.push("models.dev");
  if (!Array.isArray(router.value?.data)) missing.push("openrouter");
  const upstreamRevision = upstream.value?.release?.revision;
  if (upstreamRevision === undefined) missing.push("zcode");
  const changes = discoverChanges(
    release,
    catalog.value ?? {},
    Array.isArray(router.value?.data) ? router.value : {},
  );
  const report = { baseRevision: base.revision, upstreamRevision, missing, changes };
  await writeFile(file, JSON.stringify(report, null, 2) + "\n");
  console.info(
    `基线 ${base.revision}，官方 ${upstreamRevision ?? "未知"}，待核对 ${changes.length} 项`,
  );
  if (missing.length) throw new Error("部分目录不可用，已保留报告：" + missing.join(", "));
}

async function main([command, target]) {
  if (command === "keygen" && target) {
    const directory = relative(root, await realpath(dirname(resolve(target))));
    if (!isAbsolute(directory) && directory !== ".." && !directory.startsWith(".." + sep)) {
      throw new Error("请将私钥保存在仓库外");
    }
    const { publicKey, privateKey } = await promisify(generateKeyPair)("ed25519");
    await writeFile(
      target,
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      { flag: "wx", mode: 0o600 },
    );
    console.info("ZCODE_MODEL_PUBLIC_KEY=" + publicKeyBase64(publicKey));
    return;
  }
  const [base, changes] = await Promise.all(
    ["zcode-builtin.json", "model-feed.json"].map((file) =>
      readJson(join(root, "config/provider", file)),
    ),
  );
  const release = buildRelease(base, changes);
  if (command === "check") {
    console.info(`模型配置验证通过，基线 ${base.revision}，待发布 ${release.revision}`);
    return;
  }
  if (command === "discover") return discover(base, release, target ?? "model-changes.json");
  if (command === "publish" && target) {
    const encoded = process.env.ZCODE_MODEL_SIGNING_KEY?.trim();
    if (!encoded) throw new Error("缺少 ZCODE_MODEL_SIGNING_KEY");
    const key = createPrivateKey({
      format: "der",
      type: "pkcs8",
      key: Buffer.from(encoded, "base64"),
    });
    const manifestUrl = process.env.ZCODE_MODEL_MANIFEST_URL?.trim();
    if (manifestUrl) {
      const previous = await downloadZCodeBuiltinRelease({
        modelFeed: { manifestUrl, publicKey: publicKeyBase64(createPublicKey(key)) },
        endpointOrigin: "",
        platform: "publisher",
        appVersion: "publisher",
        request: fetch,
      });
      if (previous.kind !== "release" || previous.release.revision >= release.revision) {
        throw new Error("待发布配置必须高于已验证的线上版本");
      }
    }
    const manifest = await publishRelease(target, release, key);
    console.info(`生成 revision ${manifest.revision}，SHA-256 ${manifest.sha256}`);
    return;
  }
  throw new Error(
    "pnpm models:feed check | discover [报告路径] | keygen <私钥路径> | publish <输出目录>",
  );
}

if (import.meta.main) await main(process.argv.slice(2));

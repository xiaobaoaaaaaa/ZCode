import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import {
  resolveClientConfigRefreshIntervalMs,
  resolveOptionalZCodeAuthorization,
  ZCODE_ENV,
  ZCODE_PRODUCT_FLAVOR,
  type ZCodeJwtTokenResolver,
} from "@zcode/shared";
import { decodeZCodeBuiltinRelease, type ZCodeBuiltinRelease } from "./zcode-builtin-release.js";

const MAX_RELEASE_BYTES = 10_000_000;

export interface ModelFeed {
  readonly manifestUrl: string;
  readonly publicKey: string;
}

/** 部分配置也走独立源，下载时拒绝，避免误用另一来源的缓存或凭据。 */
export function resolveModelFeed(
  env: Readonly<Record<string, string | undefined>>,
): ModelFeed | undefined {
  const manifestUrl = env.ZCODE_MODEL_MANIFEST_URL?.trim() ?? "";
  const publicKey = env.ZCODE_MODEL_PUBLIC_KEY?.trim() ?? "";
  if (manifestUrl === "official" && !publicKey) return undefined;
  if (manifestUrl || publicKey) return { manifestUrl, publicKey };
  // 只信任安装包固定的公钥，清单自身不能指定验签密钥。原版和测试构建保留原控制面。
  if (ZCODE_PRODUCT_FLAVOR !== "personal" || ZCODE_ENV !== "production") return undefined;
  return {
    manifestUrl: "https://xiaobaoaaaaaa.github.io/zcode-models/manifest.json",
    publicKey: "MCowBQYDK2VwAyEAWQuxRb7JWhXcl5Q5vNeIY/uKDd3XWldY7c+rculFTC0=",
  };
}

const manifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    signature: z.string().base64().length(88),
  })
  .strict();

export function modelFeedSigningInput(revision: number, sha256: string): Buffer {
  return Buffer.from(`ZCode-Model-Feed-v1\n${revision}\n${sha256}`);
}

async function downloadSignedRelease(
  feed: ModelFeed,
  readBytes: (url: URL, limit: number) => Promise<Buffer>,
  reuseUrl?: string,
): Promise<ZCodeBuiltinDownloadResult> {
  const url = new URL(feed.manifestUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new DownloadBoundaryError("invalid manifest URL");
  }
  const key = createPublicKey({
    key: Buffer.from(feed.publicKey, "base64"),
    type: "spki",
    format: "der",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    key.export({ type: "spki", format: "der" }).toString("base64") !== feed.publicKey
  ) {
    throw new DownloadBoundaryError("invalid public key");
  }
  const manifest = manifestSchema.parse(JSON.parse((await readBytes(url, 4096)).toString("utf8")));
  const { revision, sha256, signature } = manifest;
  if (
    !verify(null, modelFeedSigningInput(revision, sha256), key, Buffer.from(signature, "base64"))
  ) {
    throw new DownloadBoundaryError("invalid signature");
  }
  // 文件名只能由已签名的版本产生，清单无权将下载指向其他站点。
  const releaseUrl = new URL(`releases/${revision}.json`, url);
  const refreshIntervalMs = 15 * 60_000;
  if (releaseUrl.href === reuseUrl)
    return { kind: "not-modified", url: reuseUrl, refreshIntervalMs };
  const bytes = await readBytes(releaseUrl, MAX_RELEASE_BYTES);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new DownloadBoundaryError("invalid digest");
  }
  const release = decodeZCodeBuiltinRelease(JSON.parse(bytes.toString("utf8")));
  if (release.revision !== revision) throw new DownloadBoundaryError("inconsistent revision");
  return { kind: "release", release, url: releaseUrl.href, refreshIntervalMs };
}

const clientConfigSchema = z
  .object({
    code: z.literal(0),
    data: z
      .object({
        configs: z
          .object({
            builtin_provider_config_json: z
              .string()
              .url()
              .refine((value) => {
                const url = new URL(value);
                // 内网和测试部署也会提供 HTTP 配置地址；协议准入不按产品环境区分。
                return (
                  (url.protocol === "https:" || url.protocol === "http:") &&
                  !url.username &&
                  !url.password
                );
              })
              .optional(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

export interface ZCodeBuiltinDownloadOptions {
  readonly modelFeed?: ModelFeed;
  readonly endpointOrigin: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly request: (url: string | URL, init: RequestInit) => Promise<Response>;
  readonly signal?: AbortSignal;
  readonly resolveZcodeJwtToken?: ZCodeJwtTokenResolver;
  /** 第一跳下发的地址与它相同时不请求 CDN；何时需要兜底重下由调用方决定。 */
  readonly reuseUrl?: string;
}

/** 每种结果都带第一跳下发的刷新间隔，供同步器排下一轮。 */
export type ZCodeBuiltinDownloadResult =
  | {
      readonly kind: "release";
      readonly release: ZCodeBuiltinRelease;
      readonly url: string;
      readonly refreshIntervalMs: number;
    }
  | { readonly kind: "not-modified"; readonly url: string; readonly refreshIntervalMs: number }
  | { readonly kind: "missing"; readonly refreshIntervalMs: number };

/** App/CLI 共用下载边界。总预算包含两次请求正文，不依赖 ApiClient 的响应头超时。 */
export async function downloadZCodeBuiltinRelease(
  options: ZCodeBuiltinDownloadOptions,
): Promise<ZCodeBuiltinDownloadResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 20_000);
  timer.unref?.();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  let stage = "client-config";
  try {
    if (options.modelFeed) {
      stage = "model-feed";
      return await downloadSignedRelease(options.modelFeed, readBytes, options.reuseUrl);
    }
    const url = new URL("/api/v1/client/configs", options.endpointOrigin);
    url.searchParams.set("app_version", options.appVersion);
    url.searchParams.set("platform", options.platform);
    const authorization = await resolveOptionalZCodeAuthorization(options.resolveZcodeJwtToken);
    const payload = clientConfigSchema.parse(await readJson(url, authorization));
    // 间隔与地址各自校验：间隔写错只回落默认值，不能让整次 Built-in 刷新失败。
    const refreshIntervalMs = resolveClientConfigRefreshIntervalMs(payload.data.configs);
    const downloadUrl = payload.data.configs.builtin_provider_config_json;
    if (downloadUrl === undefined) return { kind: "missing", refreshIntervalMs };
    if (downloadUrl === options.reuseUrl) {
      return { kind: "not-modified", url: downloadUrl, refreshIntervalMs };
    }
    stage = "cdn";
    const release = decodeZCodeBuiltinRelease(await readJson(new URL(downloadUrl)));
    return { kind: "release", release, url: downloadUrl, refreshIntervalMs };
  } catch (error) {
    // 不能把带 query 的 URL、响应正文或 Schema 输入（可能含凭据）交给上层日志。
    const reason = signal.aborted
      ? timedOut
        ? "timeout"
        : "cancelled"
      : error instanceof DownloadBoundaryError
        ? error.message
        : error instanceof z.ZodError
          ? `invalid schema at ${error.issues[0]?.path.join(".") || "root"} (${error.issues[0]?.code})`
          : "invalid response";
    throw new Error(`ZCode Built-in ${stage}: ${reason}`);
  } finally {
    clearTimeout(timer);
  }

  async function readJson(url: URL, authorization?: string | null): Promise<unknown> {
    const bytes = await readBytes(url, MAX_RELEASE_BYTES, authorization);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  async function readBytes(
    url: URL,
    limit: number,
    authorization?: string | null,
  ): Promise<Buffer> {
    signal.throwIfAborted();
    // 只有第一跳配置请求接收可选登录头；CDN 调用不传入，避免向资源源站泄露 JWT。
    const response = await abortable(
      options
        .request(url, {
          method: "GET",
          signal,
          credentials: "omit",
          redirect: "error",
          ...(authorization ? { headers: { Authorization: authorization } } : {}),
        })
        .then((value) => {
          if (signal.aborted) {
            void value.body?.cancel().catch(() => {});
            signal.throwIfAborted();
          }
          return value;
        }),
      signal,
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new DownloadBoundaryError(`HTTP ${response.status}`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new DownloadBoundaryError("empty body");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await abortable(reader.read(), signal);
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > limit) throw new DownloadBoundaryError("body limit exceeded");
        chunks.push(part.value);
      }
      signal.throwIfAborted();
      return Buffer.concat(chunks, bytes);
    } catch (error) {
      // cancel 不得成为新的无期限等待；释放 reader 后底层请求仍由同一 signal 取消。
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
}

class DownloadBoundaryError extends Error {}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

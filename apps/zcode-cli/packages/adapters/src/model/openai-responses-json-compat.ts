import { randomUUID } from "node:crypto";

import {
  MAX_AUDIO_INPUT_BYTES,
  MAX_TOTAL_AUDIO_INPUT_BYTES,
  ModelErrorCode,
} from "@zcode/contracts";
import { AiSdkModelAdapterError } from "./errors.js";
import { readJsonRequestBody } from "./model-option-map-fetch.js";

type ProviderFetch = typeof globalThis.fetch;

/** 锁定版 SDK 将二进制 FilePart 编成 input_file；官方 Responses 音频使用 input_audio。 */
export function createOpenAIResponsesAudioFetch(
  regularFetch: ProviderFetch,
  officialFetch: ProviderFetch,
  responsesUrl: string,
): ProviderFetch {
  return async (input, init) => {
    // Option Map 会把补丁后的正文放进 Request。只读 init 会绕过音频转换和官方端点检查。
    const bodyText = await readJsonRequestBody(input, init);
    if (!bodyText || !/data:audio\//i.test(bodyText)) return regularFetch(input, init);
    const body = asRecord(JSON.parse(bodyText));
    if (!Array.isArray(body?.input)) return regularFetch(input, init);
    let totalBytes = 0;
    for (const item of body.input) {
      const message = asRecord(item);
      if (!Array.isArray(message?.content)) continue;
      message.content = message.content.map((value: unknown) => {
        const part = asRecord(value);
        const dataUrl =
          part?.type === "input_file"
            ? part.file_data
            : part?.type === "input_audio"
              ? part.audio_url
              : undefined;
        if (typeof dataUrl !== "string" || !/^data:audio\//i.test(dataUrl)) return value;
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url !== responsesUrl) {
          throw new AiSdkModelAdapterError(
            ModelErrorCode.InvalidModelRequest,
            "Native audio requires the official OpenAI Responses endpoint for the selected provider.",
          );
        }
        if (body.model !== "gpt-6.3-astra" || message.role !== "user") {
          throw new AiSdkModelAdapterError(
            ModelErrorCode.InvalidModelRequest,
            "Native audio requires GPT-6.3 Astra user input.",
          );
        }
        const encoded = /^data:audio\/(?:mpeg|wav);base64,([A-Za-z0-9+/]+={0,2})$/.exec(
          dataUrl,
        )?.[1];
        const bytes =
          encoded && encoded.length % 4 === 0 ? Buffer.byteLength(encoded, "base64") : 0;
        if (
          bytes === 0 ||
          bytes > MAX_AUDIO_INPUT_BYTES ||
          totalBytes + bytes > MAX_TOTAL_AUDIO_INPUT_BYTES
        ) {
          throw new AiSdkModelAdapterError(
            ModelErrorCode.InvalidModelRequest,
            "Audio exceeds the request budget or is invalid. Use valid MP3/WAV files up to 20 MiB each and 64 MiB total, including earlier turns.",
          );
        }
        totalBytes += bytes;
        return { type: "input_audio", audio_url: dataUrl };
      });
    }
    if (totalBytes === 0) return regularFetch(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.delete("content-length");
    // 仅音频请求跳过端点改写；文本仍使用原路由。重定向也不能带走音频正文。
    return officialFetch(input, {
      ...init,
      headers,
      redirect: "error",
      body: JSON.stringify(body),
    });
  };
}

export function createOpenAIResponsesJsonCompatFetch(baseFetch: ProviderFetch): ProviderFetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (!response.ok || isEventStream(response)) {
      return response;
    }

    const body = await parseJsonObject(response);
    if (!body) {
      return response;
    }

    const normalized = normalizeOpenAIResponsesJson(body);
    if (!normalized) {
      return response;
    }

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");

    return new Response(JSON.stringify(normalized), {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  };
}

export function normalizeOpenAIResponsesJson(value: unknown): Record<string, unknown> | undefined {
  const response = asRecord(value);
  if (!response || !Array.isArray(response.output)) {
    return undefined;
  }

  const responseId =
    typeof response.id === "string" && response.id.length > 0 ? response.id : undefined;
  let changed = false;
  const output = response.output.map((item) => {
    const message = asRecord(item);
    if (message?.type !== "message") {
      return item;
    }

    let normalizedMessage = message;
    if (message.id === undefined && responseId) {
      // 部分 Responses-compatible 服务在非流式 compact 响应里省略
      // message.id，AI SDK 会在读取正文前拒绝整个 HTTP 200 响应。
      normalizedMessage = {
        ...normalizedMessage,
        id: `msg_${randomUUID()}`,
      };
      changed = true;
    }

    if (!Array.isArray(message.content)) {
      return normalizedMessage;
    }

    let contentChanged = false;
    const content = message.content.map((itemContent) => {
      const outputText = asRecord(itemContent);
      if (outputText?.type !== "output_text" || outputText.annotations !== undefined) {
        return itemContent;
      }

      contentChanged = true;
      return { ...outputText, annotations: [] };
    });

    if (!contentChanged) {
      return normalizedMessage;
    }

    changed = true;
    return { ...normalizedMessage, content };
  });

  return changed ? { ...response, output } : undefined;
}

function isEventStream(response: Response): boolean {
  return response.headers.get("content-type")?.toLowerCase().includes("event-stream") === true;
}

async function parseJsonObject(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    return asRecord(JSON.parse(await response.clone().text()));
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

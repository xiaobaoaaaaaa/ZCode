// 直接从 contracts 再导出，不经过 ../deps.js。Bug 根因：deps 会引入工具注册表，而 Read 工具又经
// attachment-video 依赖本文件；经 deps 再导出会形成循环，内置工具表在循环里提前求值时，
// Read 等工具条目会是 undefined。
import {
  base64PayloadByteLength,
  isAudioInputMimeType,
  isValidAudioInput,
  MAX_AUDIO_INPUT_BYTES,
  type AudioInputMimeType,
} from "@zcode/contracts";

export { base64PayloadByteLength };

export interface ValidatedAudioData {
  mime: AudioInputMimeType;
  dataUrl: string;
  sizeBytes: number;
}

/** 首次预传和冷恢复读取的是同一份 artifact，必须使用相同的 MIME 与容器校验。 */
export function parseInlineAudioDataUrl(
  dataUrl: string,
  expectedMime?: AudioInputMimeType,
): ValidatedAudioData | "attachment_audio_invalid" | "attachment_audio_too_large" {
  const header = /^data:(audio\/(?:mpeg|wav|x-wav|mp3));base64,/i.exec(dataUrl);
  if (!header) return "attachment_audio_invalid";
  const raw = header[1]!.toLowerCase();
  const mime = raw === "audio/x-wav" ? "audio/wav" : raw === "audio/mp3" ? "audio/mpeg" : raw;
  if (!isAudioInputMimeType(mime) || (expectedMime && mime !== expectedMime)) {
    return "attachment_audio_invalid";
  }
  const encoded = dataUrl.slice(header[0].length);
  if (base64PayloadByteLength(encoded) > MAX_AUDIO_INPUT_BYTES) return "attachment_audio_too_large";
  // Buffer.from 会静默丢弃非法字符或不完整的尾部，需在解码前校验。
  if (!encoded || !isStrictBase64Payload(encoded)) return "attachment_audio_invalid";
  const bytes = Buffer.from(encoded, "base64");
  if (!isValidAudioInput(bytes, mime)) return "attachment_audio_invalid";
  return { mime, sizeBytes: bytes.byteLength, dataUrl: `data:${mime};base64,${encoded}` };
}

export function parseDataUrlHeader(dataUrl: string): { mediaType: string } | undefined {
  const commaIndex = dataUrl.indexOf(",");
  if (dataUrl.slice(0, "data:".length).toLowerCase() !== "data:" || commaIndex < 0) {
    return undefined;
  }
  const mediaType = dataUrl.slice("data:".length, commaIndex).split(";", 1)[0]?.trim();
  return mediaType ? { mediaType: mediaType.toLowerCase() } : undefined;
}

export function isStrictBase64Payload(payload: string): boolean {
  if (payload.length === 0) return true;
  if (payload.length % 4 !== 0) return false;
  const paddingBytes = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  const contentLength = payload.length - paddingBytes;
  for (let index = 0; index < contentLength; index += 1) {
    const code = payload.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (!valid) return false;
  }
  for (let index = contentLength; index < payload.length; index += 1) {
    if (payload.charCodeAt(index) !== 61) return false;
  }
  return true;
}

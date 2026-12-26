import { inferAudioMimeFromPath } from "@zcode/contracts";
import { basename, type FilePartSource, type TurnAttachment } from "../deps.js";
import type { ResolvedTurnAttachment } from "../types.js";
import { safeAttachmentOriginalRef } from "./attachment-artifacts.js";

export function resolvedPlaceholderAttachment(
  attachment: TurnAttachment,
  placeholder: string,
  errorCode: string,
  options: {
    filename?: string;
    mime?: string;
    sizeBytes?: number;
    source?: FilePartSource;
  } = {},
): ResolvedTurnAttachment {
  const audio = attachment.type === "audio";
  const originalName = options.filename ?? attachment.filename ?? attachment.path;
  const filename = audio && originalName ? basename(originalName) : options.filename;
  const mime =
    options.mime ??
    (audio
      ? (inferAudioMimeFromPath(filename ?? "") ??
        attachment.mimeType ??
        "application/octet-stream")
      : undefined) ??
    (attachment.type === "image"
      ? "image/*"
      : attachment.type === "pdf"
        ? "application/pdf"
        : "text/plain");
  const safeOriginalRef = audio
    ? (attachment.path ??
      (attachment.content?.startsWith("zcode-artifact://") ? attachment.content : undefined))
    : safeAttachmentOriginalRef(attachment);
  // 失败时只发送文件名和原因。保存同一段说明，避免重启后重建出完整本机路径。
  const text = audio
    ? `[Audio not sent: ${filename || "audio"} (${errorCode}). Use a valid MP3 or WAV up to 20 MiB.]`
    : `[Attached ${mime}: ${placeholder}]`;
  return {
    contentBlock: { type: "text", text },
    filename,
    metadata: {
      ...(audio ? { pathReferenceText: text } : {}),
      errorCode,
      originalUrl: safeOriginalRef,
      recoverability: "metadata_only",
      sizeBytes: options.sizeBytes,
      storageKind: attachment.path ? "local_ref" : "metadata_only",
    },
    mime,
    source: options.source,
    // 无效 media data URL 虽已降级为占位文本，过去仍会通过 file part 的 url
    // 把 base64 正文落入 session。PDF 不得把 data URL 写入 part.data；可恢复的 artifact
    // URI 仍保留，便于后续诊断和按既定授权路径重试。
    url:
      attachment.type === "video" || attachment.type === "pdf" || attachment.type === "audio"
        ? attachment.content?.startsWith("zcode-artifact://")
          ? attachment.content
          : (attachment.path ??
            (attachment.type === "pdf" ? "inline:pdf" : (safeOriginalRef ?? "")))
        : (attachment.path ?? attachment.content ?? ""),
  };
}

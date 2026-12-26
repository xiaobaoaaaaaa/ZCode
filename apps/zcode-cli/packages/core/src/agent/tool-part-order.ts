import {
  ModelCallWrapperSchema,
  providerReplayFromPartMetadata,
  sortByCompleteIndex,
  type Logger,
  type ToolArtifactStorePort,
  type ToolPart,
} from "@zcode/contracts";
import { filePartToContentBlock, projectPersistedToolMediaContent } from "./file-part-hydration.js";
import {
  createRuntimeToolResultEntry,
  type MessageHistory,
  type ToolCallInput,
} from "./message-history.js";
import { hydrateToolSearchContent } from "./tool-search-hydration.js";

export function selectToolPartsForHistory(parts: ToolPart[]): ToolPart[] {
  // 提前执行失败或断流恢复会另建 part；同一声明只恢复最后新建的记录，旧 part 迟到更新不影响选择。
  // 保留所选记录的物理顺序，原始 parts 仍供 UI 和文件读取状态恢复使用。
  const latestByCallId = new Map(parts.map((part) => [part.callID, part]));
  const latestParts = parts.filter((part) => latestByCallId.get(part.callID) === part);
  // 只读工具可能先落盘；provider calls/results 共用同一份排序，不改 UI 的原始 parts。
  // 依次按 blockIndex（新记录）、declarationIndex（旧记录）排序；整组缺序号时保留原序。
  // 序号是否合法和库、请求投影一样用 isBlockIndex 判定：null、负数、小数按缺失处理，不参与排序。
  return (
    sortByCompleteIndex(latestParts, (part) => part.blockIndex) ??
    sortByCompleteIndex(latestParts, (part) => part.declarationIndex) ??
    latestParts
  );
}

const INTERRUPTED_TOOL_RESULT = "[Tool execution was interrupted before resume]";

export async function addToolResultsFromParts(
  input: { artifactStore?: ToolArtifactStorePort; history: MessageHistory; logger?: Logger },
  toolParts: readonly ToolPart[],
  time: number,
): Promise<number> {
  let interruptedToolCount = 0;
  const addToolResult = (...args: Parameters<typeof createRuntimeToolResultEntry>) =>
    input.history.addEntries([{ ...createRuntimeToolResultEntry(...args), time }]);
  for (const part of toolParts) {
    const toolName = historyToolNameFromPart(part);
    const modelCallWrapper = modelCallWrapperFromPart(part);
    if (part.state.status === "completed") {
      // live tool result 使用结构化媒体，但旧恢复只读取 output 摘要，
      // 导致模型切换或冷恢复后丢失 Read/MCP 产生的真实媒体。
      const attachmentBlocks = part.state.attachments
        ? await Promise.all(
            part.state.attachments.map((attachment) =>
              filePartToContentBlock(attachment, input.artifactStore),
            ),
          )
        : [];
      // 旧 completed part 也可能有 attachments；只有完整有效的 layout 才能证明
      // 它们属于新的 provider-visible 媒体内容，缺失或损坏时必须保留 legacy output。
      const projectedMediaContent =
        attachmentBlocks.length > 0
          ? projectPersistedToolMediaContent(
              part.state.metadata?.modelContentLayout,
              attachmentBlocks,
            )
          : undefined;
      const content =
        hydrateToolSearchContent(part.state.metadata?.modelContent, input.logger) ??
        projectedMediaContent ??
        part.state.output;
      // 修复原因：原来固定传 isError=false，错误结果冷恢复后丢掉 live 请求里的 is_error。按结算时存下的
      // providerIsError 还原；旧 part 没有这个标记，按成功结果回放，不按输出文字推断。
      addToolResult(
        part.callID,
        toolName,
        content,
        part.state.metadata?.providerIsError === true,
        modelCallWrapper,
      );
      continue;
    }

    if (part.state.status === "error") {
      const persistedModelContent = part.state.metadata?.modelContent;
      // 实时链路使用 ToolExecutionResult.modelContent，但旧恢复逻辑只重放
      // 面向 UI / 日志的 state.error；优先使用持久化字符串并兼容旧 session。
      addToolResult(
        part.callID,
        toolName,
        typeof persistedModelContent === "string" ? persistedModelContent : part.state.error,
        true,
        modelCallWrapper,
      );
      continue;
    }

    interruptedToolCount++;
    addToolResult(part.callID, toolName, INTERRUPTED_TOOL_RESULT, true, modelCallWrapper);
  }
  return interruptedToolCount;
}

export function toolCallInputFromPart(part: ToolPart): ToolCallInput {
  // 冷恢复与 live 一致：Gemini 签名从 tool part metadata 还原（google-gemini-protocols.md §4.3）。
  const providerReplay = providerReplayFromPartMetadata(part.metadata);
  return {
    id: part.callID,
    input: part.state.input,
    modelCallWrapper: modelCallWrapperFromPart(part),
    name: historyToolNameFromPart(part),
    ...(providerReplay ? { providerReplay } : {}),
  };
}

export function providerToolResultFromPart(part: ToolPart): { output: string; isError: boolean } {
  return {
    output:
      part.state.status === "completed"
        ? part.state.output
        : part.state.status === "error"
          ? part.state.error
          : INTERRUPTED_TOOL_RESULT,
    isError: part.state.status === "error",
  };
}

function modelCallWrapperFromPart(part: ToolPart) {
  const parsed = ModelCallWrapperSchema.safeParse(part.metadata?.modelCallWrapper);
  return parsed.success ? parsed.data : undefined;
}

function historyToolNameFromPart(part: ToolPart): string {
  const providerToolName = part.metadata?.providerToolName;
  // 空字符串在 cold hydration 中曾只能依赖 non-empty ToolPart.tool；
  // 必须按字段存在性恢复原值，不能用 truthy 判断把空名重新覆盖成占位值。
  return providerToolName !== undefined && typeof providerToolName === "string"
    ? providerToolName
    : part.tool;
}

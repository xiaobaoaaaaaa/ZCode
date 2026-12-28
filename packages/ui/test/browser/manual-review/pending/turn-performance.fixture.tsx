import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationRow, TurnHeaderRow } from "@zcode/shared/zcode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { ConversationTurnGroup } from "@/v4/ConversationTurnGroup.js";
import { buildConversationTurnRenderUnits } from "@/v4/conversationTurnRenderUnits.js";
import "@/styles.css";

const query = new URLSearchParams(location.search);
const mobile = query.get("mobile") === "true";
const theme = query.get("theme") === "light" ? "light" : "dark";
document.documentElement.className = `${theme} theme-zai-${theme}`;
const base = { turnId: "performance-footer", createdAt: 1_700_000_000_000, createdAtSeq: 1 };
const scenarios = [
  "completed",
  "running",
  "waiting",
  "blocked",
  "retry",
  "interrupted",
  "failed",
  "guide",
  "background",
  "background-running",
  "highspeed",
  "missing",
  "partial",
  "empty",
  "legacy",
  "timeline",
];

function buildRows(scenario: string): ConversationRow[] {
  const running = ["running", "waiting", "blocked", "retry", "background-running"].includes(
    scenario,
  );
  const background = scenario.startsWith("background");
  const missing = scenario === "missing" || scenario === "partial" || scenario === "waiting";
  const header: TurnHeaderRow = {
    ...base,
    rowId: 1,
    kind: "turnHeader",
    origin: background ? "backgroundResult" : "userInput",
    state: running
      ? "running"
      : scenario === "interrupted"
        ? "completedInterrupted"
        : scenario === "failed"
          ? "failed"
          : "completedSuccess",
    startedAt: base.createdAt,
    ...(scenario === "empty" ? {} : { activeMs: 12_000 }),
  };
  if (scenario !== "legacy") {
    header.performance = {
      requestCount: scenario === "waiting" ? 0 : 2,
      inputTokens: 1200,
      outputTokens: 300,
      reasoningTokens: null,
      cacheReadTokens: 600,
      cacheWriteTokens: 0,
      modelDurationMs: missing ? null : 8000,
      firstResponseTotalMs: scenario === "partial" ? 1500 : missing ? 0 : 2000,
      firstResponseCount: scenario === "partial" ? 1 : missing ? 0 : 2,
      generationDurationMs: missing ? 0 : 6000,
      timedOutputTokens: missing ? 0 : 300,
      timedRequestCount: missing ? 0 : 2,
    };
  }
  if (scenario === "timeline") {
    return [
      header,
      {
        ...base,
        rowId: 2,
        kind: "timelineMarker",
        lane: "lightBoundary",
        marker: {
          type: "modelChange",
          toProvider: "fixture",
          toModel: "example",
          toThought: "off",
        },
      },
    ];
  }
  const rows: ConversationRow[] = [header];
  if (background) {
    header.originMeta = { backgroundSource: "bash", workId: "bg", title: "E2E_BACKGROUND" };
  } else {
    rows.push({
      ...base,
      rowId: 2,
      kind: "userInput",
      origin: "realUser",
      text: "说明本轮性能统计",
      ...(scenario === "highspeed"
        ? {
            highspeed: {
              schemaVersion: 1,
              cardId: "hsc-performance",
              taskId: base.turnId,
              provider: "zai",
              model: "glm-5",
              issuedAt: 1_000,
              expiresAt: 10_000,
              savedDurationMs: 3000,
            },
          }
        : {}),
    });
    // 无正文：一轮没有工作状态，另一轮有工时、Highspeed 状态但没有可折叠内容。
    if (scenario === "empty" || scenario === "highspeed" || scenario === "waiting") return rows;
    if (scenario === "guide") {
      header.workSegments = [
        { segmentId: "initial", startedAt: base.createdAt, activeMs: 4000 },
        {
          segmentId: "guided",
          triggerEntityId: "guide",
          startedAt: base.createdAt + 4000,
          activeMs: 8000,
        },
      ];
      rows.push(
        { ...base, rowId: 3, kind: "assistantText", text: "E2E_INITIAL", state: "complete" },
        {
          ...base,
          rowId: 4,
          kind: "userInput",
          origin: "realUser",
          text: "E2E_GUIDE",
          guided: true,
          entityId: "guide",
        },
      );
    }
    rows.push({ ...base, rowId: 5, kind: "reasoning", text: "E2E_THOUGHT", state: "complete" });
  }
  rows.push({
    ...base,
    rowId: 6,
    kind: "assistantText",
    state: scenario === "interrupted" ? "interrupted" : "complete",
    entityId: "assistant-1",
    text: "你好！我是 ZCode，有什么可以帮你的吗？\n\n直接告诉我你想做什么就行。",
  });
  return rows;
}

// 在同一棵组件树切换投影，验证运行到完成时的迁移，不建立 runtime 或远控连接。
function Fixture() {
  const [scenario, setScenario] = useState(
    scenarios.find((name) => query.get(name) === "true") ?? "completed",
  );
  const [unit] = buildConversationTurnRenderUnits(buildRows(scenario));
  return (
    <>
      <main
        className="min-h-dvh bg-background text-foreground @container/conversation"
        data-scenario={scenario}
      >
        <ConversationTurnGroup
          unit={unit!}
          apiRetry={
            scenario === "retry"
              ? {
                  attempt: 3,
                  maxAttempts: 11,
                  nextRetryAt: base.createdAt + 3000,
                  reasonCode: "network",
                }
              : null
          }
          context={{
            workspacePath: "/fixture",
            theme,
            codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
            compactForRemoteControl: mobile,
            chatLoadingBlockedByInteraction: scenario === "blocked",
            messageStreamShowReasoning: true,
          }}
          onFeedbackChange={() => undefined}
        />
      </main>
      <select
        aria-label="Scenario"
        value={scenario}
        onChange={(event) => setScenario(event.target.value)}
      >
        {scenarios.map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <ZCodeIntlProvider initialLocale={query.get("locale") === "en-US" ? "en-US" : "zh-CN"}>
      <Fixture />
    </ZCodeIntlProvider>
  </TooltipProvider>,
);

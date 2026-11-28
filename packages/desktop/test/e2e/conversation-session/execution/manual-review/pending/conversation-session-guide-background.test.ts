import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_WORKSPACE, clearAppData, seedSettings } from "#e2e/helpers/desktop-app";
import { prepareIncomingMessageCapability } from "#e2e/helpers/incoming-message-capability";
import { releaseControlledReplay, waitForControlledReplay } from "#e2e/helpers/controlled-replay";
import { waitForToolCallBlockByToolCallId } from "#e2e/helpers/conversation-session-tool";
import { assertIncomingMessage } from "#e2e/helpers/incoming-message-evidence";
import {
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  approveV4Permission,
  hasV4PermissionDialog,
  sendV4Prompt,
  startNewV4Draft,
  getV4ComposerBackgroundWorkCounts,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";

describe("GI07 用户引导接手前台工具", () => {
  before(async function () {
    this.timeout(120000);
    await seedSettings({ agentAlwaysBackgroundEnabled: false });
    await prepareIncomingMessageCapability(false);
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  for (const tool of ["Bash", "Agent"] as const) {
    it(`GI07 ${tool} 后台运行时先答引导，结束后自动向父模型报告`, async function () {
      this.timeout(150000);
      const prefix = `E2E_GI07_${tool}`;
      const guide = `${prefix}_GUIDE`;
      const callId = `toolu_gi07_${tool}`;
      const backgroundReceipt =
        tool === "Bash"
          ? "Command running in background with ID:"
          : "Async agent launched successfully";
      const ready = join(DEFAULT_WORKSPACE, "guide-process-ready");
      const release = join(DEFAULT_WORKSPACE, "guide-process-release");
      if (tool === "Bash") {
        await writeFile(
          join(DEFAULT_WORKSPACE, "guide-process.cjs"),
          [
            'const fs = require("node:fs");',
            'fs.writeFileSync("guide-process-ready", String(process.pid));',
            "const deadline = setTimeout(() => process.exit(1), 110000);",
            'const timer = setInterval(() => { if (fs.existsSync("guide-process-release")) { clearTimeout(deadline); clearInterval(timer); console.log("guide-process-done"); } }, 50);',
          ].join("\n"),
        );
      } else await startNewV4Draft();
      try {
        await sendV4Prompt(`${prefix}_START`);
        if (tool === "Agent") await waitForControlledReplay("gi07-child");
        else
          await browser.waitUntil(
            async () => {
              if (await hasV4PermissionDialog()) await approveV4Permission();
              return access(ready).then(
                () => true,
                () => false,
              );
            },
            { timeout: 40000, timeoutMsg: "Bash 未进入受控运行状态" },
          );
        // Activity 也计入前台 Agent。原工具调用仍在运行，才是引导到达前的前台事实。
        expect((await waitForToolCallBlockByToolCallId(callId)).status).toBe("in_progress");
        await sendV4Prompt(guide);
        await waitForV4AssistantMessageContaining(`${prefix}_GUIDED_REPLY`, 20000);
        const query = {
          includes: [guide, backgroundReceipt],
          excludes: ["Generate a concise title", "追问生成器"],
        };
        const [guided] = await getUpstreamRequestEvidence(query);
        await assertIncomingMessage(guided!.requestJson, {
          marker: guide,
          body: guide,
          presentation: "user_steer",
          role: "user",
        });
        await waitForV4ConversationState(
          (state) => state.state !== "streaming",
          "父轮未完成引导回复",
        );
        expect((await getV4ComposerBackgroundWorkCounts())?.totalCount).toBe(1);
        if (tool === "Agent") await releaseControlledReplay("gi07-child");
        else await writeFile(release, "done");
        const notification = {
          lastUserMessageIncludes: [
            "<task-notification>",
            `<tool-use-id>${callId}</tool-use-id>`,
            "<status>completed</status>",
            ...(tool === "Agent" ? ["E2E_GI07_CHILD_RESULT"] : []),
          ],
          excludes: ["追问生成器", "Generate a concise title"],
        };
        await waitForUpstreamRequest(notification, "父模型未收到原任务的终态通知");
        await waitForV4AssistantMessageContaining(`${prefix}_FINAL`);
        expect(await getUpstreamRequestEvidence(notification)).toHaveLength(1);
      } finally {
        if (tool === "Bash") await writeFile(release, "done");
      }
    });
  }
});

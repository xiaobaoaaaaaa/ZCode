import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { TID_V4_EDIT, testId } from "@zcode/shared/test-ids";
import { getV4UserRowEditHint } from "#e2e/helpers/v4-composer-edit";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import {
  clickV4Send,
  setV4ComposerText,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4CompactMarker,
  waitForV4Edit,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("EM-C01 编辑已发文本为手动压缩", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("交接压缩进度，两个会话均可继续发送", async function () {
    this.timeout(180000);
    await prepareV4ConversationE2E();
    await sendV4Prompt("E2E_EMC_OTHER");
    await waitForV4TimelineContaining("REPLY_EMC_OTHER");
    const other = (await getV4PaneSnapshot()).sessionId!;
    await startNewV4Draft();
    for (const step of ["FIRST", "SECOND", "REPLACE"]) {
      await sendV4Prompt(`E2E_EMC_${step}`);
      await waitForV4TimelineContaining(`REPLY_EMC_${step}`);
    }
    const edited = (await getV4PaneSnapshot()).sessionId!;
    await waitForV4Edit();
    const editButton = await $(`button[data-testid^="${TID_V4_EDIT}-"]`);
    const rowId = (await editButton.getAttribute("data-testid"))?.slice(TID_V4_EDIT.length + 1);
    if (!rowId) throw new Error("编辑按钮缺少目标行号");
    await clickTestIdByDom(testId(TID_V4_EDIT, rowId));
    await browser.waitUntil(async () => (await getV4UserRowEditHint(rowId)).hint, {
      timeoutMsg: "原消息没有进入编辑态",
    });
    await setV4ComposerText("/compact");
    await clickV4Send();
    await waitForV4CompactMarker({ origin: "manual", status: "running" });
    expect((await getV4PaneSnapshot()).timelineText).not.toContain("REPLY_EMC_REPLACE");
    await releaseControlledReplay("emc-summary");
    await waitForV4CompactMarker({ origin: "manual", status: "success" });
    await selectV4TaskById(other);
    await sendV4Prompt("E2E_EMC_CONTINUE_B");
    await waitForV4TimelineContaining("REPLY_EMC_CONTINUE_B");
    await selectV4TaskById(edited);
    await sendV4Prompt("E2E_EMC_CONTINUE_A");
    await waitForV4TimelineContaining("REPLY_EMC_CONTINUE_A");
  });
});

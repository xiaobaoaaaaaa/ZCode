// PERF04/PERF05：真实 ConversationTurnGroup 的桌面/手机布局与键盘、触屏交互。
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/turn-performance.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/turn-performance");
let server, browser, origin;
before(async () => {
  await mkdir(artifacts, { recursive: true });
  server = await createServer({
    root,
    configFile: false,
    cacheDir: join(artifacts, "vite-cache"),
    plugins: [
      {
        name: "turn-performance-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
      react(),
      tailwindcss(),
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      watch: null,
    },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: "chrome" },
  );
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function assertSameLine(status, trigger) {
  const [label, summary] = await Promise.all([status.boundingBox(), trigger.boundingBox()]);
  assert.ok(label && summary && label.x + label.width <= summary.x, "摘要应排在状态右侧");
  assert.ok(
    Math.abs(label.y + label.height / 2 - summary.y - summary.height / 2) <= 2,
    "状态和摘要应同行",
  );
  assert.equal(
    await trigger.evaluate(
      (button) => button.parentElement.closest('button, [role="status"]') === null,
    ),
    true,
  );
}

for (const mobile of [false, true])
  for (const theme of ["light", "dark"]) {
    const english = theme === "dark";
    const locale = english ? "en-US" : "zh-CN";
    const device = mobile ? "mobile" : "desktop";
    test(`PERF04/PERF05 ${device}/${theme}/${locale}`, async () => {
      const width = mobile ? 390 : 1200;
      const page = await browser.newPage({
        viewport: { width, height: 800 },
        isMobile: mobile,
        hasTouch: mobile,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      const trigger = page.getByTestId("turn-performance-performance-footer");
      const panel = page.getByTestId("turn-performance-details-performance-footer");
      const history = page.locator('[data-testid^="chat-assistant-history-trigger-"]');
      const loading = page.getByTestId("chat-loading");
      const response = english ? "Average response" : "平均响应";
      const select = async (scenario) => {
        await page.getByLabel("Scenario").selectOption(scenario);
        await page.locator(`main[data-scenario="${scenario}"]`).waitFor();
      };
      const screenshot = (state) =>
        page.screenshot({
          animations: "disabled",
          path: join(artifacts, `${device}-${theme}-${state}.png`),
        });
      const activate = (button) => (mobile ? button.tap() : button.click());
      const summaryText = async () => (await trigger.innerText()).replace(/\s+/gu, " ").trim();
      const checkSummary = async (status) => {
        assert.equal(await trigger.count(), 1);
        assert.equal(await summaryText(), mobile ? "50 tok/s" : `50 tok/s · ${response} 1 s`);
        if (status) await assertSameLine(status, trigger);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
        );
      };
      const checkDetails = async (average = "1 s") => {
        await panel.waitFor();
        const value = (name) =>
          panel.getByText(name, { exact: true }).locator("..").locator("dd").innerText();
        assert.equal(await value(english ? "Requests" : "请求数"), "2");
        assert.equal(await value(response), average);
        const text = await panel.innerText();
        assert.match(text, english ? /completed main-model requests/ : /已完成的主模型请求/);
        assert.match(text, english ? /first content/ : /首个有效内容/);
        assert.match(text, /1,200/);
        assert.match(text, /—/);
        const bounds = await panel.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 800);
      };
      const dismiss = async () => {
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
      };
      try {
        await page.goto(
          `${origin}fixture?mobile=${mobile}&theme=${theme}&locale=${locale}&waiting=true`,
        );
        await loading.waitFor();
        assert.equal(await trigger.count(), 0);
        await select("running");
        await checkSummary(loading);
        assert.equal(await history.count(), 0);
        await screenshot("running");
        await activate(trigger);
        await checkDetails();
        await page.mouse.click(5, 5);
        await panel.waitFor({ state: "hidden" });

        // 同一 product turn 收口后，入口随状态迁移；鼠标、触屏和键盘不切换折叠。
        await select("completed");
        await page
          .locator('[data-testid^="chat-assistant-history-trigger-"][aria-expanded="false"]')
          .waitFor();
        assert.equal(await loading.count(), 0);
        await checkSummary(history);
        await trigger.press("Enter");
        await checkDetails();
        assert.equal(await history.getAttribute("aria-expanded"), "false");
        await screenshot("details");
        await dismiss();
        await screenshot("summary");
        await activate(history);
        await page.locator('[data-testid^="chat-assistant-history-content-"]').waitFor();
        await activate(trigger);
        await checkDetails();
        await dismiss();
        assert.equal(await history.getAttribute("aria-expanded"), "true");
        await activate(history);
        assert.equal(await history.getAttribute("aria-expanded"), "false");

        await select("guide");
        assert.equal(await history.count(), 2);
        await checkSummary(history.last());
        await trigger.press("Space");
        await checkDetails();
        await dismiss();
        assert.equal(await history.first().getAttribute("aria-expanded"), "false");
        assert.equal(await history.last().getAttribute("aria-expanded"), "false");
        await select("background-running");
        await checkSummary(loading);
        await select("background");
        await checkSummary(page.getByText(/^(已工作|Worked for)/u));
        assert.equal(await history.count(), 0, "无历史的后台状态仍是静态文字");
        await select("highspeed");
        await checkSummary(history);
        assert.equal(await page.locator("[data-highspeed-saved-duration]").count(), 1);
        for (const end of ["interrupted", "failed"]) {
          await select(end);
          await checkSummary(history);
          assert.equal(await history.getAttribute("aria-expanded"), "true");
        }
        for (const fallback of ["empty", "blocked", "retry"]) {
          await select(fallback);
          assert.equal(await loading.count(), 0);
          assert.equal(await history.count(), 0);
          assert.equal(
            await page.locator("[data-zcode-chat-loading-slot]").count(),
            Number(fallback === "retry"),
          );
          await checkSummary();
          await activate(trigger);
          await checkDetails();
          await dismiss();
        }
        for (const scenario of ["missing", "partial"]) {
          await select(scenario);
          assert.doesNotMatch(await summaryText(), /tok\/s/);
          await activate(trigger);
          await checkDetails(scenario === "missing" ? "—" : "1.5 s");
          assert.match(await panel.innerText(), scenario === "missing" ? /0\/2/ : /1\/2/);
          await dismiss();
        }
        for (const scenario of ["legacy", "timeline"]) {
          await select(scenario);
          assert.equal(await trigger.count(), 0);
        }
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }

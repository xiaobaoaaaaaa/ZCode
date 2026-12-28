import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, normalizePath } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = normalizePath(fileURLToPath(new URL("../../../../../../", import.meta.url)));
const entry = "packages/ui/test/browser/manual-review/pending/follow-up-completion.fixture.tsx";
let server, browser;
before(async () => {
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      tailwindcss(),
      {
        name: "follow-up-fixture",
        configureServer(vite) {
          vite.middlewares.use((req, res, next) => {
            if (!req.url.startsWith("/?")) return next();
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(
              `<meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/${entry}"></script>`,
            );
          });
        },
      },
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry] },
    server: { watch: null, hmr: false, host: "127.0.0.1", port: 0 },
  });
  await server.listen();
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

for (const mobile of [false, true]) {
  test(`${mobile ? "手机" : "桌面"}：点击、Tab、普通输入与空格`, async (t) => {
    const page = await browser.newPage({
      hasTouch: mobile,
      isMobile: mobile,
      viewport: { width: mobile ? 390 : 900, height: 720 },
    });
    t.after(() => page.close());
    const errors = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.stack);
    });
    const input = page.getByRole("textbox");
    const url = server.resolvedUrls.local[0] + (mobile ? "?mobile" : "?desktop");
    await page.goto(url, { timeout: 120000 });
    const button = page.getByRole("button", { name: /检查修改/ });
    assert.deepEqual(errors, []);
    await button.waitFor({ timeout: 8000 });
    assert.match(await button.innerText(), mobile ? /点击填入/ : /Tab/);
    if (mobile) await button.tap();
    else await button.click();
    await page.keyboard.type("!");
    assert.equal(await input.textContent(), "检查修改？!");
    await page.reload();
    await input.click({ position: { x: 300, y: 12 } });
    assert.equal(await input.textContent(), "");
    await page.keyboard.press("Tab");
    assert.equal(await input.textContent(), "检查修改？");
    await page.reload();
    await input.focus();
    // 直接派发 InputEvent 以保留 isComposing；软键盘可能完全不派发 keydown。
    await input.evaluate((element) => {
      element.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: " ",
          isComposing: true,
          cancelable: true,
          bubbles: true,
        }),
      );
    });
    assert.equal((await input.textContent()).replaceAll(" ", " "), " ");
    await page.reload();
    await input.focus();
    for (const mode of ["soft", "physical"]) {
      if (mode === "soft") await page.keyboard.insertText(" ");
      else await page.keyboard.press("Space");
      assert.equal((await input.textContent()).replaceAll(" ", " "), mobile ? "检查修改？" : " ");
      await page.reload();
      await input.focus();
    }
    await input.evaluate((element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "粘贴内容");
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    await page.keyboard.type(" b");
    assert.equal(await input.textContent(), "粘贴内容 b");
    assert.equal(await button.count(), 0);
    await page.goto(url + "&none");
    await input.focus();
    await page.keyboard.insertText(" ");
    await page.keyboard.type("a b");
    assert.equal((await input.textContent()).replaceAll(" ", " "), " a b");
    assert.deepEqual(errors, []);
  });
}

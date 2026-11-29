import assert from "node:assert/strict";

export async function assertChatLoadingMotion(page) {
  const loading = page.getByTestId("fixture-chat-loading");
  const orbs = loading.locator("canvas");
  const label = loading.locator(".animated-gradient-text");
  const pixels = () => orbs.evaluate((canvas) => canvas.toDataURL());
  const waitForMotion = (previous) =>
    page.waitForFunction(
      (before) =>
        document.querySelector('[data-testid="fixture-chat-loading"] canvas').toDataURL() !==
        before,
      previous,
    );

  await orbs.scrollIntoViewIfNeeded();
  await waitForMotion(await pixels());
  assert.equal(
    await label.evaluate((node) => getComputedStyle(node).animationTimingFunction),
    "steps(24)",
  );

  await page.emulateMedia({ reducedMotion: "reduce" });
  await orbs.waitFor({ state: "hidden" });
  await loading.locator("svg").waitFor({ state: "visible" });
  assert.equal(await loading.locator("svg circle").count(), 28);
  assert.equal(await label.evaluate((node) => node.getAnimations().length), 0);
  const still = await pixels();
  await page.waitForTimeout(180);
  assert.equal(await pixels(), still, "Hidden canvas should stop drawing");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await orbs.waitFor({ state: "visible" });
  await waitForMotion(still);
}

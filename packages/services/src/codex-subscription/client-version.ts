import { z } from "zod";
import { compareSemverVersions } from "@zcode/shared";

export const stableClientVersionSchema = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/);
const releaseSchema = z.object({
  name: z.literal("@openai/codex"),
  version: stableClientVersionSchema,
});
const BASELINE_VERSION = "0.171.0";
const STABLE_RELEASE_URL = "https://registry.npmjs.org/@openai%2fcodex/latest";
const SIX_HOURS = 6 * 60 * 60_000;
const TEN_MINUTES = 10 * 60_000;

export function createCodexClientVersionResolver(
  fetch: typeof globalThis.fetch,
  now: () => number,
) {
  let version = BASELINE_VERSION;
  let nextCheck = 0;
  let checking: Promise<void> | undefined;

  async function check() {
    try {
      // npm 只提供公开版本信息，不能复用带订阅令牌的 backend 请求。
      const response = await fetch(STABLE_RELEASE_URL, {
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error("Codex release unavailable");
      const metadata = releaseSchema.parse(await response.json());
      if (compareSemverVersions(metadata.version, version) === 1) version = metadata.version;
      nextCheck = now() + SIX_HOURS;
    } catch {
      nextCheck = now() + TEN_MINUTES;
    }
  }

  return async (previous: string | undefined, refresh = false) => {
    if (refresh || now() >= nextCheck) {
      checking ??= check().finally(() => {
        checking = undefined;
      });
      await checking;
    }
    return previous && compareSemverVersions(previous, version) === 1 ? previous : version;
  };
}

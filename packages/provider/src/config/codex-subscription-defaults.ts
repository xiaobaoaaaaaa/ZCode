import { ModelConfig, ModelConfigRules, type ModelConfigRule } from "./model-config.js";

const efforts = ["low", "medium", "high", "xhigh", "max"];
const allEfforts = [...efforts, "ultra"];
const subscriptionRules: ModelConfigRule[] = (
  [
    [String.raw`gpt-(?:6\.2-sol|6\.1-(?:sol|terra))`, 475000, allEfforts],
    [String.raw`gpt-(?:6\.2-astra|6-(?:astra|sol)|5\.6-(?:sol|terra))`, 258400, allEfforts],
    [String.raw`(?:gpt-(?:6-luna|5\.6-luna|reserve)|codex-auto-review)`, 258400, efforts],
  ] as const
).map(([modelMatch, contextWindow, levels]) => ({
  type: "provider-site",
  apiTypeMatch: "openai-responses",
  baseUrlMatch: String.raw`https://chatgpt\.com/backend-api/codex`,
  modelMatch,
  config: ModelConfig.fromData({
    properties: {
      contextWindow,
      inputFormat: {
        supportsText: true,
        supportsImage: true,
        supportsAudio: false,
        supportsVideo: false,
        supportsPdf: false,
      },
    },
    optionSpecs: { reasoningLevel: { values: levels } },
  }),
}));

/** 远端整份 Active 可替代安装包的 Built-in。在快照中补入订阅规则，保留磁盘内容与修订号的对应关系。 */
export function withCodexSubscriptionDefaults(builtin: ModelConfigRules): ModelConfigRules {
  return new ModelConfigRules([...builtin.rules(), ...subscriptionRules]);
}

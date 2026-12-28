# 本轮性能摘要

## 产品规则

每个有已完成请求的 product turn 只显示一个可点击的性能摘要。运行和结束后统一显示
`52 tok/s · 平均响应 0.8 s`，不再带「本轮」、运行状态或请求数。对话面板窄于 480px 时
收起平均响应及其分隔符，保留速度和详情入口。未知值用 `—`，不以零填补。首笔请求
完成前、无统计的旧历史和纯时间线维护轮不显示入口。中断、失败仍保留已完成请求统计。

- 运行中与底部「工作中」及计时同行，不放进播报加载状态的区域。原有重连提示、
  权限确认、问答或维护活动抑制加载时，不恢复「工作中」，已完成请求的摘要仍可打开。
- 结束后与最后一条可见工作状态（含「已停止」）同行。引导产生的多个视觉工作段共用
  整轮统计，不逐段重复。后台唤醒轮沿用其自身状态行；无历史时状态文字仍不可折叠。
- 没有可见工作状态行时在该轮工作区末尾单独保留入口，不制造状态行或空折叠区。
  摘要不依赖 hover，不在轮尾操作栏重复。摘要按钮与折叠触发器并列，不嵌套；
  点击、触屏、Enter/Space 只打开详情，Escape 或外部点击关闭，不改变过程的展开状态。

详情依次列出请求数、平均响应、平均输出速度、模型请求耗时、生成耗时、输入、输出、
推理、缓存读取和写入 Token。请求数仅含本轮已完成的主模型请求。平均响应是从发起模型
请求到收到首个有效内容（可能是思考或工具调用）的平均等待时间，不是整轮耗时、正文首字
或点击发送到屏幕绘制的时间。仅按有首响应记录的请求算术平均，不改变统计字段或单位。
速度是具有完整耗时及输出 Token 的请求之
`Σ outputTokens / Σ(durationMs - timeToFirstContentMs)`，排除首响应等待和工具耗时。
详情明确采样请求数，避免部分模型未提供 usage 时误称全轮完整数据。
模型请求耗时包含首响应等待；不同请求求和，不将 Highspeed 的耗时字段改作普通统计。
Token 遵循现有 ModelUsage：inputTokens 已含缓存读/写，不重复相加。

## 所有者、接口与恢复

```mermaid
sequenceDiagram
  participant Adapter as 模型 Adapter
  participant Runtime as CLI Runtime
  participant Store as Assistant transcript
  participant Projection as CLI ProductProjection
  participant UI as Desktop / Web / 手机
  Adapter->>Runtime: completed duration / firstContent + result usage
  Runtime->>Runtime: 绑定 assistantMessageId，构造 requestPerformance
  Runtime->>Store: metadata.requestPerformance（沿用 assistant 保存）
  Runtime->>Projection: ModelComplete.requestPerformance
  Projection->>Projection: 主轮过滤、requestId 去重、聚合 turnHeader.performance
  Projection->>UI: desktop-continuous delta / web-remote-replayable snapshot
  Store->>Projection: cold hydration 合成相同 requestPerformance
  UI->>UI: ConversationTurnGroup 选择唯一状态行或独立入口
  UI->>UI: TurnPerformanceSummary 格式化；Popover 开关独立于工作段折叠
```

统计的单一所有者为 CLI ProductProjection；UI 只读 turnHeader.performance，无计时器、
额外查询、事件旁路订阅或持久缓存。Runtime 只捕获当前模型 step 的完成事实并随原有
assistant 保存；发布统计前仅补 metadata，不提前设置 assistant.completed/finish，最终保存保留同一指标。未完成、失败重试、compact/title/sampling/subagent 不混入主轮统计。
`requestId` 使用 assistantMessageId；去重状态随候选 projection clone/commit，重复投递
不累计，旧 turn 的迟到事件不得污染新 turn。guide 继续属于原 product turn。
已有 Host owner/lease、workspaceIdentity 与 remoteSessionId 路由原样复用；Main/relay
不存储统计。新字段 optional，旧 CLI、旧历史或无 timing 仍可阅读；无数据不显示入口。
metadata 随 transcript 保存与分支选择，冷恢复只读取活动历史，不恢复已回滚的请求。

## 验收与范围

| ID     | 设置、动作                                      | 断言                                                     | 证据计划                         |
| ------ | ----------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| PERF01 | 同轮两次模型请求，间隔工具执行                  | 速度按生成时长加权；首响应平均；输入缓存不双计           | CLI 投影回归                     |
| PERF02 | 重复请求、旧 turn 迟到、compact/subagent        | 不重复、不串轮、不计旁路请求                             | CLI 投影回归                     |
| PERF03 | 保存 assistant metadata 后冷恢复；两种 delivery | live/cold 数值一致；snapshot/delta 保留字段              | CLI hydration 与协议回归         |
| PERF04 | 桌面/390px 手机、浅/深色、中/英文；点击及键盘   | 与工作状态同行、折叠独立，窄屏收起响应；详情完整且不出屏 | 浏览器真实 ConversationTurnGroup |
| PERF05 | 运行 → 完成、引导多段、后台、中断、无状态行     | 每轮仅一处；无状态保留，旧历史无入口，缺失数据不伪造 0   | 浏览器 + CLI                     |

PERF04–05 固定投影样本，核对请求数、平均响应和速度，覆盖有数据时加载被抑制及重连替代加载。
不按模型、工作区或投递链路重复排列展示用例：不改请求采集、聚合、持久化和恢复，仍以
PERF01–03 为统计口径证据。

不新增 App 业务单测。浏览器 fixture 验证真实组件和 projection 输入，不替代实际远端
设备或真实供应商速度测量；正式跨设备链路沿用现有协议，本次须报告未实测部分。

## 本次验证

2026-12-28：`node --test packages/ui/test/browser/manual-review/pending/turn-performance.test.mjs` 的 PERF04–05 共 4 组通过。覆盖桌面、390px 触屏模拟、中文浅色和英文深色，检查同行位置、独立折叠、每轮唯一入口、请求数和平均响应，截图见 `packages/desktop/.e2e-artifacts/turn-performance/`。不涉及实际模型测速或手机真机输入法。

2026-11-12：CLI 540 项回归和浏览器 4 组布局/交互验收通过；根类型检查、
桌面 E2E 类型检查、CLI 逐包类型检查、架构和改动代码格式检查通过。
根 Lint 为 0 错误 / 545 存量告警，CLI Lint 为 0 错误 / 86 存量告警。
CLI 标准类型检查入口因缺少 turbo 无法执行，使用 pnpm 递归逐包入口完成等价检查。
完整日志、桌面/手机深浅色截图见 `packages/desktop/.e2e-artifacts/turn-performance`。
真实供应商与手机远控连接未实测；浏览器 fixture 不等同于正式 Electron E2E 转正。

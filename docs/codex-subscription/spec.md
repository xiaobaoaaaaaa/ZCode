# Codex 订阅接入

基线：3.17.1-personal.1。用户确认手动切换账号；完成验证后发布 personal 版本。

## 产品规则

设置 → 模型供应商提供 ChatGPT / Codex 账号面板。使用官方设备授权页面登录，支持取消、过期重试、重新登录、移除本地账号。每个账号绑定一个独立 Provider；通过现有模型选择器手动切换账号与模型。额度不足时保留该账号并报告错误，不自动切换。退出移除 ZCode 本地凭据和绑定该账号的自定义供应商，不撤销其他客户端的登录；旧会话引用不自动切换到其他账号。先删除凭据，再清理供应商；清理失败可重试，不能恢复已退出的凭据。

按账号发现可用模型，显示订阅类型、各额度窗口剩余百分比与重置时间，以及服务器提供的额外 credits。未知额度显示未知；查询失败保留上次成功值并标记过期。401 / 无效 refresh token 显示需要重新登录；网络错误不删除账号。不把百分比换算成虚构的请求次数或金额。

本功能直接接入 ZCode 的 Responses 模型执行器；不是通过用户另行部署 CC Switch。外部 Claude Code 的配置改写与通用本地代理不属于本次账号接入。不得读取或覆盖其他应用的 auth.json。

## 设置入口与模型同步

- ChatGPT / Codex 在模型供应商的账号导航中拥有独立入口，与 BigModel / Start Plan 复用相同导航按钮、选中态和右侧详情容器；不再在供应商面板上方单独铺开账号块。
- 选择状态仍由 ModelProviderSection 的 selectedNodeKey 唯一持有；只有选中 Codex 时挂载账号详情。离开详情取消未完成的设备登录，返回重新读取账号投影。Host 不支持 Codex 时不显示入口。
- 详情复用 ProviderLogo 与官方 PlanStatusCardSurface：套餐标题、邮箱副标题、图标刷新与更多菜单。已登录时不显示教程、workspace ID、完整重置日期时间或长成功段落；workspace 身份在邮箱提示中保留，完整重置时间通过可聚焦提示查看。
- 额度采用与官方相同的数字 + 进度条小卡，168 小时显示每周，其余按服务端窗口时长命名；条形长度限制在 0–100%，未知额度显示未知，不伪造额度。额外 credits 为 0 时省略，为正数或不限量时显示。过期/重新登录等异常仍可见。
- 每个账号卡片下展示服务端发现的“可用模型”列表与“同步模型”操作；此列表只表示账号模型目录，不假装是本地已启用列表，不增加无服务状态支撑的开关。同步成功仅在该账号按钮旁显示短状态；不持久化另一份绑定状态。多账号互不混淆。
- 刷新保留图标按钮及无障碍标签；重新登录和退出在更多菜单中，键盘和手机可达。空账号才显示登录说明。窄屏额度卡自动换行，模型长名不撑破布局；中英文、深浅主题一致。
- Host 通过固定 npm 元数据端点匿名读取 OpenAI 发布的 `@openai/codex` 稳定版。首次使用及使用中每六小时检查一次，失败后十分钟再查；账号面板手动刷新可立即重查。请求限时三秒且拒绝重定向。目录查询参数、目录请求头以及每个 Responses 请求共用同一兼容版本。账号保存最近使用的版本，查询失败时沿用它或内置的 0.171.0 下限。型号准入仍由订阅后端决定。
- 登录只发现账号和模型；“添加 / 同步模型”通过既有 ProviderSettingsService 创建/补充个人供应商，不改变当前会话模型。新建时不传 `initialConfig.group`，分组由 ProviderConfigService 唯一设置；再次同步保留既有模型配置，不重复创建模型或供应商。
- 同步失败使用专门的重试文案，不把本地配置错误归因为网络或要求重新登录；原始异常不直接显示，避免泄露账号信息。

```mermaid
sequenceDiagram
  participant Settings as Settings selectedNodeKey
  participant Panel as Codex 详情投影
  participant Host as CodexSubscriptionService
  participant Provider as ProviderSettingsService
  Settings->>Panel: 选中 Codex，挂载
  Panel->>Host: listAccounts
  Panel->>Host: 刷新账号目录
  Host->>Codex: 使用当前兼容版本查询模型目录
  Codex-->>Host: 返回该账号的可用模型
  Host-->>Panel: 保存并返回更新后的目录
  Panel->>Host: connectAccount(accountId)
  Host->>Provider: 创建供应商（不传 group）/补齐模型
  Provider-->>Panel: 既有 Provider 变更事件刷新模型选择器
  Host-->>Panel: 同步完成
  Settings->>Panel: 切换导航，卸载并取消待授权登录
```

## 订阅模型的推荐参数

Host 同步账号的模型成员。Personal 客户端在读取所选 Built-in Release 的配置快照时附加订阅推荐规则，按 Responses 协议、Codex 端点及模型 ID 解析。Bundled、较新的远端 Active 和只持有 Active 的 CLI Worker 使用同一规则。下载内容、修订号及磁盘缓存按原协议比较，个人规则最后叠加。已同步模型加载新配置即可应用推荐值，个人精确覆盖和手动配置优先。

2026-12-06 核对的 Codex 目录按 `context_window × effective_context_window_percent / 100` 给出默认有效窗口。Astra 6.2 的计算为 272,000 × 95% = 258,400。长上下文上限 `max_context_window` 仅用于可选扩展。以下各模型的输入模态均为文本和图片。

| 模型 ID                                                                     | 有效窗口（token） | 思考档位（从低到高）          |
| --------------------------------------------------------------------------- | ----------------: | ----------------------------- |
| `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`                               |           475,000 | low、medium、high、xhigh、max |
| `gpt-6.2-astra`, `gpt-6-astra`, `gpt-6-sol`, `gpt-5.6-sol`, `gpt-5.6-terra` |           258,400 | low、medium、high、xhigh、max |
| `gpt-6-luna`, `gpt-5.6-luna`, `gpt-reserve`, `codex-auto-review`            |           258,400 | low、medium、high、xhigh、max |

首次选择使用订阅 Responses 接口支持的最高档 max。Codex 目录中的 ultra 是包含自动委派的客户端模式，直接作为 reasoning.effort 会收到 invalid_value。用户切换档位后，请求使用所选的 `reasoning.effort`。旧会话若保存了新目录不支持的档位，沿用既有的重选流程。目录用于校准内置规则，运行时只对表内模型应用这些推荐参数。

验收覆盖生产和测试配置、旧版同步留下的仅含 enabled 的个人规则、手动覆盖、同名公共 API 模型，以及带图片和所选思考档位的订阅请求。

### GPT‑6.3 Astra 原始音频

OpenAI Codex 的[模型目录](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/models-manager/models.json#L3-L14)为精确模型 `gpt-6.3-astra` 声明 `text`、`image`、`audio`；[Responses 协议](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/protocol/src/models.rs#L965-L1026)定义 `input_audio` 的 inline `audio_url`。同步仍只使用账号发现的模型，不凭内置能力配置添加账号尚不可用的模型。已同步的模型使用固定 Codex Responses 站点推荐规则获得音频能力，个人模型配置仍可关闭。

两条入口是手动 MP3/WAV 附件与模型 `Read`；复用 CLI session artifact、权限、预算和历史投影。音频只发往该账号现有的固定 Codex Responses 地址，不走端点改写、不跟随重定向、不自动回退到其他供应商。账号鉴权、SSE 和本地会话的所有者均不变。合成回放验证准确字节、原工具调用 ID、compact、冷恢复、同名网关隔离及不支持模型的省略；真实订阅验收需另行确认。

## 所有者与接口

- Host 的 Codex subscription service 唯一管理授权过程、账号、刷新和额度；凭据复用加密 CredentialService。
- 同一数据目录的 Host 通过独立文件锁串行化账号存储事务与 refresh-token 轮换；每次事务重读，不以窗口内缓存覆盖其他窗口的更新。
- Renderer / 手机 Web 只获取无令牌 DTO 和设备授权码，通过 hooks 发出命令；不持久化账号真相。
- Provider 配置只存 `access: { type: codex-account, accountId }`。令牌经现有请求级 runtime-headers RPC 注入 CLI。固定 `https://chatgpt.com/backend-api/codex`，禁止 endpoint routing 将订阅凭据重定向至自定义源。
- 每个物理模型请求前检查有效期，提前 60 秒刷新；刷新失败保留错误并允许重新登录。不重放已经产生输出的请求。
- 重新登录绑定账号身份（用户 + ChatGPT workspace）；错账号不能覆盖目标。取消、移除与过期后，迟到授权结果不能复活账号。登录过程使用随机 ID，poll 单飞并遵守服务端 interval。

```mermaid
sequenceDiagram
  participant UI as Desktop / Web UI
  participant Host as 目标 Host 账号服务
  participant Store as 加密凭据 + 跨进程锁
  participant Provider as 既有 ProviderSettingsService
  participant OAuth as OpenAI OAuth / Codex API
  participant CLI as 已有 Agent runtime
  UI->>Host: startLogin / pollLogin(loginId)
  Host->>OAuth: 申请设备码 / 换取令牌
  Host->>Store: 校验仍有效的登录代次，提交账号
  Host-->>UI: 无令牌账号与模型 / 额度
  UI->>Host: connectAccount(accountId)
  Host->>Provider: Provider 配置仅写账号引用
  CLI->>Host: runtime headers(accountId, requestId, workspace identity)
  Host->>Store: 锁内读取 / 刷新令牌
  Host-->>CLI: 当前请求临时鉴权
  CLI->>OAuth: 固定 Codex Responses endpoint
```

Desktop continuous 与手机 replayable 共用目标 Host；本功能不新增消息流或修改会话 owner/lease。断线后重新读取账号快照；授权过程只在原 Host 存活期间有效。远程账号不回传至本地凭据库。

## 影响范围

Provider access schema / Registry → 请求级鉴权协议 → Host 服务与加密存储 → CLI Responses transport；设置页 hook → 账号面板。API-key、智谱账号与原有配置迁移保持原语义。codegraph 当前不可用，使用源码引用检索定位。新增模块纳入 architecture-policy。

## 验收与证据计划

| 场景                                 | 预期                                                                | 验证方式                             |
| ------------------------------------ | ------------------------------------------------------------------- | ------------------------------------ |
| 设备登录、等待、成功、过期、取消     | 单飞；无令牌 DTO；取消后迟到结果丢弃                                | 隔离 Host 集成用例 + UI E2E          |
| 重复登录、错账号重新登录             | 不重复创建；不覆盖其他账号                                          | 隔离 Host 集成用例                   |
| 过期令牌与并发请求                   | 一次轮换；持久化成功才返回                                          | 隔离 Host 集成用例                   |
| 移除与迟到刷新                       | 不复活账号；旧模型下次请求失败                                      | 隔离 Host 集成用例                   |
| 首次/重复同步                        | 真实 ProviderConfigService 接受创建，模型启用且无重复；新模型可补齐 | 隔离运行时场景，外部授权使用合成响应 |
| Codex 导航与同步失败                 | 同组卡片选中、详情切换/取消、错误可重试；390px 中英文/深浅色不溢出  | 浏览器验收 + 更新 CS-02              |
| 模型发现与手动切换                   | 每个账号独立 Provider，无自动切换                                   | CLI + UI E2E                         |
| 模型目录兼容版本                     | 已获授权的账号刷新可发现 GPT-6.2 Sol 和 Astra，后续同步补齐模型     | 同账号目录对照与隔离 Host 运行时验收 |
| 额度成功、未知、网络失败、401        | 正确剩余/重置，保留旧值且标记 stale，重新登录提示                   | 隔离 Host 集成用例                   |
| Responses 文本、工具调用、错误、取消 | 兼容 backend 字段与 SSE；不泄漏令牌至其他 URL                       | CLI adapter 回归                     |
| 窄屏、深浅主题、中英文               | 操作可达，长文案换行                                                | UI E2E / 截图                        |

剪枝：自动切换已由用户排除；不增加外部应用凭据同步。真实账号授权需用户在浏览器完成，mock 证据不得写成真实订阅联网通过。

# 个人版模型配置独立发布

## 4.2.0-personal.3 上线合同

个人版固定使用 [zcode-models](https://github.com/xiaobaoaaaaaa/zcode-models) 的
[签名清单](https://xiaobaoaaaaaa.github.io/zcode-models/manifest.json)。公钥与客户端一同发布。
个人版生产包内置同一份 revision 54 作为离线基线，首次启动无网络也能使用 GPT-6.3 Astra 五档。
ZCode 仓库的 main 仅同步上游。模型仓库默认分支保管后续规则和工作流，发布工具使用固定版本的
Personal 源码。自动任务只产出报告，发布需手动触发。发布时同时验证公开地址的签名与正文。

未显式设置来源时，只有编译身份 personal 且环境 production 自动使用此源。显式成对传入的参数优先，
仅传其中一项时拒绝刷新。将清单地址单独设为 `official` 可切回原控制面。账号服务和个人设置不变。
验收覆盖编译身份隔离、独立源与离线包一致、真实 HTTPS 下载、重启、安装版本和已有设置保留。

## 产品规则

维护者在发布前合并 Git 中审阅过的正式配置 `config/provider/zcode-builtin.json` 与
`config/provider/model-feed.json` 的型号差异。只允许添加已存在模板的模型成员和模型规则。
同一组内差异排在基线之后，跨组沿用原有优先级，个人精确配置最后叠加。客户端只接收一份
完整 Release，不在线合并两个来源。发现任务对照官方配置、models.dev 和 OpenRouter，
生成待审核报告。第三方数据不直接参与执行，厂商文档及实际入口验证作为审核依据。

本轮用 [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 验收。
旧正则只识别 gpt-6-astra，导致新版落入开关兜底。为 OpenAI Responses 增加已确认的
五档 low、medium、high、xhigh、max，支持带路径前缀的模型 ID。新增 OpenAI 模板成员，
配置 1,050,000 上下文、图片输入与结构化输出，继承 128,000 输出上限。其他协议和未确认变体保留原规则。
已有选项失效沿用原有重选流程，运行中的 Model 不变。

## 来源、协议与状态所有者

Host 与独立 CLI 启动时读取 `ZCODE_MODEL_MANIFEST_URL` 和 `ZCODE_MODEL_PUBLIC_KEY`
（Ed25519 SPKI DER 的标准 Base64）。两者都为空时按编译身份选择默认来源和对应的缓存路径。
设置任一即选择独立源，配置不完整或无效时刷新失败，保留可用基线。切换配置重启生效。
只允许无认证信息、查询串、片段的 HTTPS 清单地址，拒绝重定向，不读取账号令牌。
账号服务地址及登录逻辑保持不变。缓存按原端点、平台、客户端版本、完整清单地址和公钥隔离。
独立 CLI 的工作区及上级目录 .env 不能设置清单地址、公钥或签名密钥，避免项目文件在缓存选定后切换信任来源。
签名私钥只用于发布进程，生成时保存在仓库外。
发布时如提供 `ZCODE_MODEL_MANIFEST_URL`，先以签名密钥对应的公钥读取线上版本。
线上版本不可验证、同号或较新均终止发布，防止在空白 CI 目录中重复使用旧版本。
发现报告仅输出差异和来源状态，正式发布只读取 Git 中审阅过的配置。

`manifest.json` 仅包含 schemaVersion=1、正安全整数 revision、小写十六进制 sha256、
标准 Base64 signature。签名输入为 UTF-8 编码的 `ZCode-Model-Feed-v1\n<revision>\n<sha256>`。
客户端先验签，再按清单同目录的 `releases/<revision>.json` 下载原始字节，验证 SHA-256、
完整 Release 解码及 revision 一致性。新发布须递增 revision，恢复旧行为也使用更高版本。
每 15 分钟检查独立清单，沿用手动强制重下、自动 URL 复用、失败退避与 20 秒总预算。

```mermaid
sequenceDiagram
  participant P as 维护者与发布工具
  participant S as HTTPS 静态站点
  participant H as Host 或独立 CLI
  participant C as 原有刷新协调器与 Active 文件
  participant R as Registry
  P->>P: 审核合并并校验规则，签名
  P->>S: 发布版本文件与清单
  H->>C: 启动、定时或手动刷新，取得租约
  C->>S: 拉取清单并验签，按需下载版本文件
  C->>C: 校验摘要与版本，丢弃旧端点或过期结果，原子写入
  C->>R: 等待账号版本对齐并叠加个人配置
  R->>H: 新建 Model 采用更新的能力
```

托管 Worker 继续读取 Host 物化的文件，手机使用目标 Host 的结果。更新失败不得清空缓存或
切到另一远端。相同版本同内容幂等，低版本不更新，同版本异内容拒绝。

## 验收

- 隔离密钥和临时目录发布，真实下载器和文件刷新路径验证五档与参数映射、个人覆盖以及缓存复用。
- 错误密钥、签名篡改、正文篡改、版本不符、低版本、非法地址、失败断网均不得取代已生效配置。
- 切换 URL 路径或公钥后不共用旧的 Active 和租约。无独立源时官方刷新节奏及账号请求保持原样。
- 工程测试覆盖合并、重复发布保护、无效规则、发现报告只读。定时任务只供审阅，发布需要明确触发。

## 维护与发布

### 检查差异

在仓库根目录执行。Node 和 pnpm 版本见 `mise.toml`。

```sh
pnpm models:feed discover model-changes.json
pnpm models:feed check
pnpm test:engineering scripts/test/model-feed.test.mjs
```

`discover` 匿名查询官方客户端配置，并比对 [models.dev](https://models.dev/) 中与模板同名的目录
和 [OpenRouter](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)
中的新增 ID 和上下文差异。报告包含所有未收录的 ID。上游 revision 仅代表本次请求所用平台和
应用版本。来源缺失时保留部分报告并返回非零。不要直接导入外部目录，需核实具体入口的能力与档位。

更新上游时先审阅正式基线，再修改 [差异文件](../../config/provider/model-feed.json)。
`members` 的键是现有模板 ID，值为新增的模型 ID 列表。其余字段沿用正式配置的五种
[模型规则](./configuration.md)。同一模型已有个人覆盖时仍优先使用个人设置。
将 revision 提升至高于正式基线和已发布版本的整数。发布工具校验完整 Release 和模板成员，
测试环境的 `zcode-builtin.test.json` 不参与个人版发布。

### 本地签名

在受信任的发布机器上首次生成密钥，私钥仅保存在用户可读的仓库外位置，命令只打印公钥。
不要将私钥放到客户端、项目 .env、静态站点或命令参数中。PowerShell 示例使用独立发布进程。

```powershell
$keyFile = Join-Path $HOME "zcode-model-signing.key"
pnpm models:feed keygen $keyFile
$env:ZCODE_MODEL_SIGNING_KEY = (Get-Content -Raw -LiteralPath $keyFile).Trim()
try {
  pnpm models:feed publish dist/model-feed
} finally {
  Remove-Item Env:ZCODE_MODEL_SIGNING_KEY
}
```

后续使用原密钥，跳过 keygen。工具会回读验签，先生成版本文件再切换清单。首次发布时不设置
`ZCODE_MODEL_MANIFEST_URL`，后续将它设为现有清单的 HTTPS 地址以检查远端版本。
也可将输出目录交给独立静态站点或专门的配置仓库。先上传版本文件，再上传清单，
确保静态站点按原字节提供 JSON，不重写换行、不要求登录、不重定向。

### GitHub Actions

[工作流](https://github.com/xiaobaoaaaaaa/zcode-models/blob/main/.github/workflows/model-feed.yml) 在独立模型仓库的默认分支每日 03:23 UTC 生成审核报告，
也可手动选择 discover。定时任务不使用签名密钥。发布时按以下步骤操作。

1. 在独立的模型仓库中维护 `model-feed.json`，工作流使用固定提交的客户端源码完成合并和验收。publish 会替换该仓库整个 Pages 网站，
   只部署当前清单及对应的版本文件，旧版本从 Git 记录恢复。
2. 参考 [GitHub Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)，在 Pages 的 Source 中选择 GitHub Actions。将私钥文件的 Base64 文本保存为
   Actions secret `ZCODE_MODEL_SIGNING_KEY`。限制默认分支和发布权限。
3. 在默认分支手动运行 Model feed 并选择 publish。首次成功后将站点的完整
   `manifest.json` 地址写入仓库变量 `ZCODE_MODEL_MANIFEST_URL`，供后续发布前核验。
4. 在客户端配置该地址与独立取得的公钥。更换公钥需重新分发信任配置，建议使用新清单路径。

### 客户端启用和恢复

桌面 Personal 生产包无需设置。自定义源时将公钥和地址放在启动 Host 或独立 CLI 的进程环境中。配置完成后重启，后续模型更新无需重启。
以下 PowerShell 示例中的两项需替换为实际发布结果。

```powershell
$env:ZCODE_MODEL_MANIFEST_URL = "https://models.example.org/manifest.json"
$env:ZCODE_MODEL_PUBLIC_KEY = "<keygen 打印的公钥值>"
pnpm dev:desktop
```

设置 → 模型设置 → 刷新可立即重下。使用 OpenAI Responses 的 `gpt-6.3-astra` 检查五档。
如之前保存过自定义推理等级，需要先恢复对应字段的继承。移除两个环境变量并重启可回到
编译默认源。切换到原控制面时仅设置 `ZCODE_MODEL_MANIFEST_URL=official`，原官方缓存与个人配置保留。

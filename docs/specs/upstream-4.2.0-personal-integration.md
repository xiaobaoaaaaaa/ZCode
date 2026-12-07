# 官方 4.2.0 与 Personal 合入规格

从 Personal 4.0.0-personal.6（a6c57660）合并官方 4.2.0（82a618d4），共同基线为 a4b44451。集成版本为 4.2.0-personal.1。后续同步沿用 AGENTS.md 的取舍规则。

| 范围 | 合入与验收 |
| --- | --- |
| Agent、会话 | 沿用官方后台子代理、完成通知和历史恢复；保留单次模型选择、引导撤回与后台交接、工作区助手、辅助对话历史隔离。检查 CLI 执行与恢复回归。 |
| 桌面与手机 | 官方负责远端 worktree、附件预览与浏览器连接；保留独立窗口、Personal 应用与数据身份、更新渠道、Windows 开源 CUA 和 Android 客户端。端到端场景继续使用既有入口。 |
| 输入与模型 | 保留长文编辑、Tab 追问补全和 Codex 订阅配置；合入官方草稿恢复、编辑重发和新版模型协议。 |
| 发行 | 使用 Personal 版本号和新的 Android versionCode；检查发布元数据、锁文件与身份隔离。 |

桌面 continuous → Host owner/lease → CLI 接纳与执行 → 桌面实时事件。
手机 replayable → 同一 Host 和 CLI → 快照与缺口回放。CLI 持有会话事实，Host 持有组织态。

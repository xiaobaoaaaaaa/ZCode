# 本轮性能展示

入口 TurnPerformanceSummary 只接收 turnId 和 CLI performance。无已完成请求不显示，
未知值为 —；简略只显示输出速度和平均响应，窄屏收起响应。Popover 显示本轮已完成的
主模型请求数、平均响应（从请求开始到首个有效内容）、采样范围及用量。
组件仅拥有浮层开关，无服务、计时和持久状态。ConversationTurnGroup 每轮仅放置一次：
运行时与加载反馈、结束后与最后一个可见工作状态并列，不能嵌进折叠触发器；无状态行时
保留独立入口。统计与验收见 docs/ui/turn-performance-summary.md。

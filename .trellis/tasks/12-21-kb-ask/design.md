# 设计

`knowledgeRoutes.ts` 只负责外部检索/读取/模型调用和协议映射，配置由 managed gateway 传入 RelayConfig。检索结果按 path 合并相邻块，按行读取后以编号拼入固定系统提示词。模块级 busy 锁串行化模型请求，所有上游请求均有超时和不泄露正文的错误处理。

手机端复用 connection/http 的 apiGet/apiPost，在 AgentPicker 的 WorkspaceHeader 添加入口。KnowledgeSheet 保存答案和出处，历史 key 以 profile scope 隔离。答案引用使用文本分段和按钮渲染，原文弹层通过 `/api/kb/note` 读取扩展行范围。

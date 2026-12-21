# 知识库问答

## 目标
手机向当前电脑提问，网关检索本机知识库后调用本地 OpenAI 兼容模型回答，返回可展开的行号出处。

## 验收
- gateway.json 的 knowledgeBase 配置严格校验本机 URL、路径前缀、模型参数和 key 文件权限。
- 网关提供 `/api/kb/ask`、`/api/kb/note`、`/api/kb/status`，设备鉴权、并发锁、错误码、引用和内容上限符合需求。
- 手机选择 Agent 页有书本入口，KnowledgeSheet 支持提问、答案引用、原文查看、按电脑隔离的 20 条历史和错误提示。
- 新增网关及手机隔离测试，接入 package scripts 和 CI，补充文档与 CHANGELOG。

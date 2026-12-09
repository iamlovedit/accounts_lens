# 规范索引

`specs/` 定义目标行为和验收标准。先读通用规范，再按任务选读专题并补齐联读项。模板交付范围见[模板规范](template.md)，现有工具和命令见 [AGENTS.md](../AGENTS.md)。

## 通用必读

- 所有修改先读[验证与交付](validation.md)，按影响范围和交付阶段确定检查项。
- 后端任务读[架构](backend/architecture.md)，涵盖分层、依赖、事务归属和 C# 约定。
- 前端任务读[前端概述](frontend/overview.md)。修改源码、工具链或测试时还须读[测试与验证](frontend/testing.md)。
- 涉及模板复制、命名、工具链、首次启动或发布流程时读[模板规范](template.md)。

## 按任务选读

| 涉及内容 | 专题 |
| --- | --- |
| HTTP 路由、版本、校验、响应、错误码、序列化、认证、限流、幂等 | [API 设计](backend/api-design.md) |
| 业务请求与响应加密、密钥协商、防重放 | [传输加密](backend/transport.md) |
| 多步写入、提交、回滚、隔离级别、重试 | [数据库事务](backend/transactions.md) |
| PostgreSQL、Redis、配置、凭据、启动、迁移、健康检查、可信代理、部署 | [基础设施](backend/infrastructure.md) |
| 日志、审计、安全事件、敏感数据 | [日志与脱敏](backend/logging-security.md) |
| 状态归属、请求、缓存、错误处理 | [状态与数据](frontend/state-and-data.md) |
| 组件、样式、主题、布局、交互 | [界面设计](frontend/ui-and-design.md) |
| 登录、会话、受保护路由、浏览器安全 | [前端认证](frontend/auth.md) |
| 页面、路由、表单、国际化 | [路由与表单](frontend/routing-forms-i18n.md) |
| 构建、别名、格式化、性能、枚举生成 | [构建与契约](frontend/build-and-contracts.md) |
| 首次部署、安装凭证和配置持久化 | [首次部署](features/setup.md) |
| 账号、凭据版本、TOTP、解锁和历史清除 | [账号凭据库](features/vault.md) |
| 通行密钥登录、管理、二次解锁 | [通行密钥](features/passkeys.md) |
| 本站用户资料和近期成功登录 | [个人主页](features/profile.md) |
| 本站密码登录的两步验证、验证器绑定和停用 | [登录 TOTP](features/login-totp.md) |

新增业务领域时在 `features/` 下单独建文件并登记到上表。

## 联读规则

跨端契约变更即使只改一端，也须阅读两端相关规范。

- 请求、响应或错误契约变更联读《API 设计》和《状态与数据》。公开枚举或序列化变更联读《API 设计》和《构建与契约》。
- 认证与会话联读《API 设计》《基础设施》《前端认证》和《状态与数据》。
- 数据库重试联读《数据库事务》和《基础设施》。健康路由联读《基础设施》和《API 设计》。
- 涉及凭据、日志或审计输出时联读《日志与脱敏》。涉及主题状态或表单请求时联读《状态与数据》。

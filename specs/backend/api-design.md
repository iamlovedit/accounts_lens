# 后端 API 设计

[首次部署](../features/setup.md)使用仅在安装期间可用的同源端点，独立于下述版本化业务 API。

下述 JSON、错误和幂等契约适用于[传输加密](transport.md)内层。所有业务端点强制加密。

## 路由与版本

- 所有业务端点（含认证与管理）在 `app.MapGroup("/api")` 下注册，禁止无前缀别名。开发和反向代理转发时保留完整路径。
- 使用 `Asp.Versioning.Http` 管理 Minimal API 版本，`Asp.Versioning.OpenApi` 集成框架 OpenAPI；Swagger UI 使用同一套按版本生成的文档。
- 版本只从 URL 路径读取，业务路由模板为 `/api/v{version:apiVersion}/...`；初始版本为 1.0，通常通过 `/api/v1/...` 访问，`/api/v1.0/...` 表示同一版本。
- `AddApplicationApiVersioning` 统一注册版本服务；`MapApiVersion(majorVersion, minorVersion = 0)` 在 `/api` 组下创建版本组，并为其端点显式指定版本。不同版本可注册相同资源路径，各自选择对应的处理函数。
- 请求必须显式携带 URL 版本；不支持通过查询参数或请求头选择或覆盖版本，不将缺少版本的请求回落到 v1。缺少版本、未注册版本或无法解析的版本路径返回 404。
- 版本化接口通过 `api-supported-versions` 响应头报告该版本组支持的版本。

## 开发 API 文档

- 仅在 `Development` 注册 Swagger UI（`/swagger`）和两种文档入口（`/swagger/{documentName}/swagger.json`、`/openapi/{documentName}.json`）。
- 开发文档按 `v1`、`v2` 等版本分组，每个文档只包含对应版本的业务端点，文档路径替换为具体版本，不保留 `{version}` 参数；健康检查不出现在业务文档中。
- 无业务端点时仍保留空的 v1 开发文档；注册新版本的业务端点后，其文档和 Swagger UI 版本选项自动出现。

### 路由与文档验收

- 同一资源的 v1/v2 分别命中对应处理函数，新增 v2 不改变 v1。非法路径不执行业务，代理转发后路径与注册路由一致。
- 两种文档入口的同版本接口一致。非开发环境不暴露任一入口或 UI。[健康检查](infrastructure.md#健康检查)独立于业务路由、版本和文档。

## 请求校验

使用 FluentValidation 库。请求 DTO 的 validator 在应用程序集扫描并以 Scoped 注册；Minimal API 通过 `.WithRequestValidation<TRequest>()` 显式启用，使用 `ValidateAsync` 并传递请求取消令牌，异步规则必须可用。校验在业务处理前完成，不以同步 MVC 自动校验代替。

### 校验验收

- 登录使用 FluentValidation，缺失/空邮箱、非法邮箱（含 CR/LF）及缺失/空密码返回 400，不执行认证或写入登录事件；不在登录时额外施加注册密码复杂度规则。
- 校验失败的统一字段详情、错误码及敏感信息约束见本文「统一响应」。
- 新端点可复用过滤器；Scoped validator、异步规则和嵌套字段路径均正常工作。

## 统一响应

```json
{"succeed":true,"data":{},"traceId":"..."}
```

```json
{"succeed":false,"code":"USER_NOT_FOUND","message":"用户不存在","traceId":"...","details":{}}
```

业务响应使用统一 envelope，成功返回 2xx，失败使用语义 HTTP 状态码。未匹配路由及框架直接生成的响应允许无正文，下述 415 必须补齐。常见映射为参数/格式错误 400，认证失败 401，权限不足 403，资源不存在 404，重复数据或状态冲突 409，上游服务失败 502，未处理异常 500。客户端不得只依赖 `succeed` 判断请求是否失败。

### 异常映射

- FluentValidation 失败返回 400 + `INVALID_REQUEST`；`details.errors` 为字段路径到错误文案数组的映射，例如 `{"errors":{"email":["邮箱格式不正确"],"password":["请输入密码"]}}`。字段路径各段使用 camelCase，保留数组索引，例如 `items[0].email`。文案使用可公开信息，不包含提交的值、密码或 validator 的内部状态。
- Minimal API 的正文缺失、null、JSON 格式/类型错误返回 400 + `INVALID_REQUEST`，不暴露解析异常。其他 `BadHttpRequestException` 保留框架状态码，使用相同错误码及安全文案；业务路由因不支持的媒体类型直接返回的空 415 同样补齐统一 envelope。Development 与 Production 行为一致。
- 应用服务的业务异常只携带业务错误码和公开文案，由 API 统一映射 HTTP 状态。未映射的错误安全返回 500。用户验证限流与 IP 限流均返回 429 和对应窗口秒数的 `Retry-After`。
- API 层的 `ApiException` 保留明确指定的语义状态码、业务错误码和可公开详情。
- EF `DbUpdateException` 中 PostgreSQL 唯一约束违反（23505）映射为 409 + `DATA_CONFLICT`；外键违反（23503）映射为 409 + `REFERENCE_CONFLICT`；`DbUpdateConcurrencyException` 映射为 409 + `CONCURRENCY_CONFLICT`。响应不包含 SQL、约束名、表名、数据库异常或输入值。
- 其他异常保持 500 + `INTERNAL_ERROR`，不得把所有数据库错误或服务端取消都当作业务冲突。
- 客户端已取消的 `OperationCanceledException` 不生成错误正文、不记录未处理异常；响应尚未开始时标记 499 供请求日志诊断。响应已开始的其他异常继续传播，由服务器结束连接，不追加 envelope 或更改状态码。

### 响应验收

- 非法登录字段一次返回所有字段错误。凭据校验见[认证与会话](#认证与会话)。
- 畸形正文在各环境返回统一安全 envelope，包含 `traceId`。
- 实际 PostgreSQL 唯一/外键失败与 EF 并发失败返回相应 409 错误码；未分类失败仍返回安全 500。
- 客户端取消与响应已开始的异常不触发二次错误正文写入。

## JSON 契约

业务接口响应使用 camelCase JSON，并全局忽略值为 `null` 的属性；业务字段仍可为空，但为空时不出现在响应体中。

### 枚举 JSON 契约

`AccountsLens.Contracts` 项目中的 `ContractJson` 是 HTTP API 与前端契约生成器共用的枚举序列化配置。普通契约枚举使用 camelCase，`ErrorCode` 使用 SCREAMING_SNAKE_CASE；`JsonStringEnumMemberName` 的显式成员名称必须保留。抽取或调整配置不得改变现有 API 字符串值。

生成文件与同步检查见[公开枚举](../frontend/build-and-contracts.md#公开枚举)。

### 错误码体系

使用 PascalCase 的 C# 枚举成员，禁止硬编码错误码。转换保留连续大写缩写，例如 `OAuthAuthorized` 转为 `OAUTH_AUTHORIZED`。

- `*NotFound` - 资源不存在
- `Invalid*` - 输入验证失败
- `*InUse` - 资源被引用，无法删除
- `*LimitExceeded` - 配额或限流
- `*Conflict` - 业务规则冲突（如资源已被占用）
- `*InvalidStateTransition` - 状态机非法转换

## HTTP 幂等请求边界

[账号凭据库](../features/vault.md)使用独立的数据库事务处理幂等写入，披露和解锁逐次校验权限。凭据响应禁止进入 Redis 重放缓存。以下规则适用于通用中间件。

仅处理携带非空白 `Idempotency-Key` 的业务 POST、PUT、PATCH、DELETE。其他请求正常执行。键超过 200 字符返回 400 + `INVALID_REQUEST`。

按操作者、HTTP 方法、路由模板和键区分记录。指纹包含实际路径（含 PathBase）、查询、Content-Type 和正文。查询按键排序，保留同键值顺序并转义分隔符。JSON 递归排序对象属性，保留数组顺序；非 JSON 或解析失败按原始字节比较。

| 验收场景 | 结果 |
| --- | --- |
| 有效记录的指纹不同，包括资源 ID 不同 | 409 + `IDEMPOTENCY_KEY_REUSED` |
| 同请求仍在执行，或占位冲突后记录已消失 | 409 + `IDEMPOTENCY_KEY_IN_PROGRESS`，执行占位默认有效 60 秒，执行期间续期 |
| 同请求命中已保存结果 | 重放状态码、内容类型、正文和适用的 `Set-Cookie`、`Cache-Control`，不重复执行业务或写入成功事件 |
| 结果保存与过期 | 仅保存未超限的 2xx，默认上限 1,000,000 字节、有效期 12 小时。失败、超限或记录过期后再次请求可重新执行 |

并发验收使用真实 Redis。原子占位，只有当前执行者能续期、完成或移除记录。验证同键只执行一次、长请求续期、过期交接后旧执行者不能覆盖或删除新记录，以及结果过期和超限后可重新执行。

无法确认占位时不执行业务。执行后缓存操作失败保留原结果或异常，记录脱敏诊断。租约丢失、进程中断或结果未保存时可能再次执行，严格去重的写入须有持久化业务约束。

## 认证与会话

浏览器仅用 Cookie Session。读取会话和滑动续期在 Redis 中原子执行，仅延长仍存在的会话。过期或已登出的会话访问受保护接口返回 401。所有状态变更请求须校验可信 Origin 或提供等效 CSRF 防护。会话标识不得进入响应正文、URL 或日志。

| `/api/v1/auth` 下的验收场景 | 结果 |
| --- | --- |
| POST `/login` 密码正确且未启用 TOTP | 创建 Redis 会话，设置 HttpOnly、Secure、SameSite=Lax Cookie，返回当前身份并记录登录成功 |
| POST `/login` 密码正确且已启用 TOTP | 返回 202 和短期挑战，不创建会话、不下发 Cookie。通过[登录 TOTP](../features/login-totp.md)验证才返回当前身份 |
| 用户不存在或密码错误 | 应用服务保存失败事件并返回凭据无效结果。API 层统一映射为 401 + `INVALID_CREDENTIALS` 和“邮箱或密码错误”，不下发 Cookie |
| GET `/me` | 返回数据库中的当前身份，无有效身份返回 401 |
| POST `/logout` | 要求已认证，撤销会话、清除 Cookie 并记录登出事件。登出后原会话不能恢复身份 |

本人有效会话的查看与撤销及登录密码修改见[个人主页](../features/profile.md)。

登录响应及登出成功响应带 `Cache-Control: no-store`，完成登录或登出后才写入或清除 Cookie。密码登录、登出及 TOTP 相关端点均跳过通用幂等重放。同一用户的两个会话使用相同幂等键登出时，各自的原 Cookie 均须失效。跨存储失败须验证以下行为。

- 创建会话后，登记或保存登录事件失败（含取消）时，独立尝试撤销新会话并传播原错误。补偿失败仅记录脱敏诊断，残留会话依赖过期回收。
- 登出先撤销会话。事件写入失败仍返回错误，已撤销的会话保持失效，即使浏览器仍持有 Cookie。数据库提交结果未知时不自动重放。

登录端点 `/api/v1/auth/login` 使用基于客户端 IP 的固定窗口限流，默认每分钟允许 5 次请求，队列长度为 0。超过阈值返回 HTTP 429、`RATE_LIMIT_EXCEEDED` 错误码和 `Retry-After` 响应头；限流拒绝仍使用统一错误 envelope。此策略只应用于密码登录端点，[通行密钥](../features/passkeys.md)另行分阶段限流，不影响 `/api/v1/auth/me`、登出或其他业务端点。部署在可信反向代理后时，按[可信反向代理](infrastructure.md#可信反向代理)配置地址转发和中间件顺序。

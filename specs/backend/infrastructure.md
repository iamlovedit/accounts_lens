# 后端基础设施

独立安装模式遵循[首次部署](../features/setup.md)。下述启动、配置和业务请求规则适用于正常服务，向导安装也可从受保护的持久目录加载配置。

Redis 同时保存[传输加密](transport.md)的加密短期密钥和防重放记录。启动前配置独立的 Transport:WrappingKey，各实例一致。

## 配置与凭据

- 配置类放在 `Options/`，命名空间为 `AccountsLens.Application.Options`。
- 连接键为 `ConnectionStrings:Postgres` 和 `ConnectionStrings:Redis`。环境变量分别为 `ConnectionStrings__Postgres` 和 `ConnectionStrings__Redis`。
- 可提交配置只使用占位值，不含密码或具体内网地址。禁止提交真实凭据。
- 本地 Compose 从环境变量或 Git 忽略的 `.env` 读取凭据并向容器注入配置。应用不自动读取 `.env`，本机开发使用 User Secrets 或环境变量。
- Staging、Production 和任何承载真实数据的环境必须通过受保护的安装目录、环境变量或密钥管理系统提供完整连接信息。

## 数据库基础配置

- `DatabaseOptions` 绑定 `Database` 节点，统一管理连接超时、SQL 超时、瞬时失败重试次数和最大重试等待；默认分别为 15 秒、30 秒、3 次、5 秒。非法参数阻止启动，重试次数为 0 时不重试。
- 数据库 SQL 按 PostgreSQL 17 的功能范围生成，兼容项目支持的 PostgreSQL 17+。
- 表名、列名、主外键和索引名使用 snake_case；单复数遵循显式实体映射或 DbSet 命名。每个实体通过 `IEntityTypeConfiguration<T>` 配置字段长度、精度、唯一约束、索引、关系和删除行为，DbContext 自动扫描应用程序集。
- 应用生成的业务时间统一使用注入的 `TimeProvider.GetUtcNow()`，生产环境使用系统时钟。Redis 过期时间仍由 Redis 管理。`DateTimeOffset` 直接使用 Npgsql 映射，入库必须为零偏移；外部输入在接口边界调用 `ToUniversalTime()` 标准化，未经处理的非零偏移由驱动拒绝写入。表示时间点的 `DateTime` 写入必须为 UTC；Local 和 Unspecified 值拒绝写入。时间点映射为 `timestamp with time zone`，纯日期 `DateOnly` 映射为 `date`，可空值仍保留 null。
- 禁止 PostgreSQL 详细错误数据。仅 Development 启用 EF 详细诊断，SQL 日志遵循[日志规范](logging-security.md)。
- 读取和写入的重试边界见[数据库事务](transactions.md)。

## Redis 基础配置

Redis 用于会话存储、幂等和队列互斥。会话和通行密钥使用 Redis 6.2 起提供的 GETDEL、SET PXAT 和 ZADD GT，仓库 Compose 使用 Redis 7。

- 单机 Redis 通过 Lua 同步维护会话与用户索引。Cluster 中既有键可能跨槽，先登记索引，再按相同绝对到期时间写入会话。续期仅更新仍存在的会话，撤销优先删除会话键。索引残留由有效性校验和过期清理处理。
- 首次升级到 v2 会话索引时重新扫描仍有效的会话，修复旧索引缺项，沿用原键和剩余期限。
- Redis 连接字符串缺失、格式非法或没有端点时阻止启动。
- `RedisOptions` 绑定 `Redis` 节点：`KeyPrefix`（默认 `accounts-lens:`，缓存键统一前缀）、`ConnectTimeoutSeconds` 与 `SyncTimeoutSeconds`（默认 5 秒，允许 1–60 秒）；非法参数阻止启动。
- Redis 为必需依赖：启动时在监听 HTTP 前建立连接并验证连通性，连接失败进程以非零状态退出。
- 缓存与分布式锁访问统一通过 `ICacheRepository`（`Persistence/Caching/`），键自动附加 `KeyPrefix`；值使用 camelCase、忽略 null 的 JSON 序列化；分布式锁复用 `TryAddAsync` 以唯一令牌和过期时间获取（SET NX），释放时用 `CompareExchangeAsync` 按令牌校验并删除（Lua compare-and-del），旧令牌不得释放新锁，不得绕过封装直接操作 `IConnectionMultiplexer` 业务键。

## 健康检查

- 健康检查代码、注册和路由集中放在 `HealthChecks/` 目录。`Options/HealthChecksOptions.cs` 绑定 `HealthChecks:TimeoutSeconds`，默认 5 秒，允许 1–60 秒，非法值阻止 HTTP 启动。
- `/health/live` 只检查 HTTP 响应能力，不访问 PostgreSQL 等外部依赖。`/health/ready` 检查 PostgreSQL 与 Redis 连通性；正常返回 200，异常或超时返回 503。`/health` 与 ready 使用相同检查，兼容当前入口。
- 分别中断数据库和 Redis，live 保持 200，ready 和 `/health` 返回 503；依赖恢复后无需重启应用即恢复为 200。响应期限独立于驱动取消清理，超时后的探测自行完成资源释放。
- 健康检查使用框架的纯文本 Healthy/Unhealthy 状态，不返回连接字符串或异常细节，不使用业务响应 envelope。
- 部署后端容器时使用 `/health/ready`，默认每 30 秒检查一次，超时 6 秒，连续失败 3 次判为 unhealthy，启动宽限期 60 秒。数据库使用 `pg_isready`，使用 Compose 一同部署时，后端通过 `depends_on: condition: service_healthy` 等待数据库；启动迁移仍在监听 HTTP 前执行。
- Compose 中 PostgreSQL 数据使用持久卷；健康状态与容器退出后的重启策略分别配置。

## 启动时数据库初始化

模板初始表范围见[模板规范](../template.md)。

- Development、Staging 和 Production 每次启动都在监听 HTTP 端口或执行维护命令前检查待执行的 EF Core migrations。
- 每次启动都使用当前 `ConnectionStrings:Postgres` 调用 `MigrateAsync`；存在待执行 migration 时向前应用，无待执行项时仅完成 EF 模型一致性校验后继续启动。
- 由 EF Core 获取迁移锁。PostgreSQL 的锁按数据库隔离，在同一数据库会话中覆盖迁移历史初始化、读取和全部迁移事务。启动迁移使用独立的数据库连接，等待锁沿用 SQL 命令超时配置。正常完成时解锁，连接断开时由 PostgreSQL 释放。启动连接需要保持数据库会话的绑定。
- 发现未登记的同名表、列等实际结构冲突时，保留原异常并终止启动。
- migration、数据库连接或待迁移模型校验失败时进程以非零状态退出，不允许旧数据库结构继续提供服务。
- Development 迁移后默认运行 Seeder，可用 `DevelopmentSeed:RunOnStartup=false` 关闭。缺少管理员邮箱或密码时告警并跳过，执行失败则阻止启动。
- 邮箱去除首尾空白并转小写。已有账号保持不变。并发初始化同一新邮箱时，各实例均能启动，且只创建一个账号和一条审计记录。
- Staging 和 Production 即使显式启用也禁止执行开发 Seeder。

### 启动验收

- 空数据库普通启动后所有 migrations 均已应用，API 才开始提供服务。
- 多实例从同一空库启动均成功，每项迁移仅应用一次。预先持锁时，并发实例须等待，空库的迁移历史表仍未建立。重复启动不重复迁移，且迁移失败后锁可再次获取。各环境按上述 Seeder 规则验收。
- CI 和本地普通启动不依赖预先执行 `dotnet ef database update`。

## 可信反向代理

- `ReverseProxyOptions` 绑定 `ReverseProxy` 节点。`Enabled` 默认 false；`ForwardLimit` 默认 1，允许 1–10 跳；`KnownProxies` 为显式 IPv4/IPv6 地址列表，`KnownNetworks` 为 CIDR 网段列表，均默认空。
- 启用转发必须至少配置一个可信 IP 或网段；非法 IP/CIDR、任意地址（`0.0.0.0`/`::`）、`/0` 网段或非法跳数阻止启动。清除框架默认 loopback 信任，不通过空白名单信任所有代理。
- 只接受可信代理的 `X-Forwarded-For` 和 `X-Forwarded-Proto`。从右向左最多处理配置的跳数，遇到不可信中间跳停止。未知代理、禁用转发或无法获取远端地址时忽略转发头。原始 Host 保留，不接受 `X-Forwarded-Host` 或 `X-Forwarded-Prefix`。
- 转发头处理位于请求日志、Origin 校验、路由限流和认证之前。可信代理必须保留原始 Host，正确设置/追加客户端地址与协议；面向公网的入口代理必须清除客户端伪造的转发头。
- 部署只通过 `ReverseProxy` 配置信任边界；不要使用自动信任所有代理的环境开关。`Auth:TrustedOrigins` 仍独立管理前端来源。

### 代理验收

- 可信 IP、IPv4/IPv6 CIDR 和 IPv4 映射的 IPv6 代理可正确恢复客户端地址及协议，不改写 Host。
- 同一可信代理后的不同客户端独立消耗登录限额；未知代理伪造转发地址不能绕过限额。
- 默认单跳不接受伪造的最左地址，多跳遇到未知中间代理即停止。
- 缺少信任配置或参数非法时启动失败；默认配置直接访问正常，且不接受转发头。

## 前后端单镜像部署

- 从仓库根目录构建一个应用镜像，由 ASP.NET Core 在容器的 8080 端口同时提供前端和 API。PostgreSQL、Redis 独立运行，部署凭据在运行时注入。
- 仓库 `compose.yaml` 支持启动 Accounts Lens 和独立的 PostgreSQL、Redis 容器。应用等待两项依赖健康，通过 `app.env` 读取运行时变量，使用 `/health/ready` 作为容器健康探针，默认只绑定本机的 8080 端口。
- 验收时，首页和构建出的静态资源可访问，直接刷新无扩展名的前端路由可加载首页。缺失的静态资源、非 GET/HEAD 请求及 `/api`、`/health`、`/swagger`、`/openapi` 路径及其子路径不回退到首页。没有前端产物时保留独立 API 的行为。
- 推送 `v<主版本>.<次版本>.<修订号>` 标签时，GitHub Actions 完成[完整验证](../validation.md#完整验证)，构建 `linux/amd64` 和 `linux/arm64` 镜像。使用隔离的 PostgreSQL 和 Redis 分别启动两个按摘要拉取的镜像，检查页面、静态资源、路由和健康端点。通过后，将同一个多架构镜像发布到 GHCR 的版本标签和 `latest` 标签，并验证两者的摘要一致。发布任务串行执行，`latest` 随发布顺序更新。

通行密钥的外部来源配置、Redis 挑战和 PostgreSQL 存储见[通行密钥](../features/passkeys.md)。

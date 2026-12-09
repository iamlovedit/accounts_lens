# Accounts Lens

自托管的账号凭据库，集中管理账号、密码、TOTP 和 SSH 密钥，支持通行密钥登录。

## Docker 单镜像部署

**GHCR 镜像**　`ghcr.io/iamlovedit/accounts_lens:latest`

前端和 API 共用一个镜像，支持 `linux/amd64` 和 `linux/arm64`。[compose.yaml](compose.yaml) 同时启动 PostgreSQL 17 和 Redis 7。需要 Docker Compose 2.30+ 和 OpenSSL。

以下配置对应当前源码。部署前请在 [GitHub Packages](https://github.com/iamlovedit/accounts_lens/pkgs/container/accounts_lens) 确认目标版本。

### 首次部署

新安装没有默认账号。首次打开首页会进入安装向导。已有部署请直接看[升级](#升级)，保留原密钥和数据卷。

**使用已有 PostgreSQL 和 Redis** 时，只需启动应用并挂载持久目录。数据库需已创建，数据库用户需有迁移权限。

```sh
docker run -d --name accounts-lens --restart unless-stopped \
  -p 127.0.0.1:8080:8080 -v accounts-lens-data:/app/data \
  ghcr.io/iamlovedit/accounts_lens:latest
docker exec accounts-lens cat /app/data/setup.token
```

**使用仓库 Compose 一起部署数据库和 Redis** 时，在新部署目录生成两项服务密码。已有 `.env` 时沿用原文件。运行未发布的源码时，先执行 `docker build -t accounts-lens:local .` 并设置 `export ACCOUNTS_LENS_IMAGE=accounts-lens:local`。

```sh
(
  set -euC
  umask 077
  pg=$(openssl rand -hex 24)
  redis=$(openssl rand -hex 24)
  printf 'POSTGRES_PASSWORD=%s\nREDIS_PASSWORD=%s\n' "$pg" "$redis" > .env
)
docker compose up -d
docker compose exec accounts-lens cat /app/data/setup.token
```

打开[首页](http://localhost:8080/)，远程访问请使用 HTTPS 或 SSH 本地转发。安装凭证只能在服务器上读取，请勿分享。若容器刚启动尚未生成文件，稍后重试。

1. 验证安装凭证。使用 Compose 时保留默认主机 `postgres`、`redis` 和容器端口，分别填写 `.env` 中的密码并测试连接。外部服务填写容器可达的地址。
2. 按需填写通行密钥公开来源，设置首个管理员邮箱和密码。完成后自动切换到登录页。
3. 安装期间仅 `/health/live` 正常，`/health/ready` 返回 503，首次启动不要使用 `--wait`。安装完成后执行 `curl -fsS http://localhost:8080/health/ready` 验证。

**备份整个 /app/data 卷、外部配置和 PostgreSQL**。向导自动生成独立的凭据库及传输密钥，连同连接信息加密保存到 `installation.enc`。同卷的 `master.key` 可解密配置，须限制卷和备份访问，备份与数据库分开保管。丢失任一文件可能导致凭据永久无法恢复。不要删除卷或重新生成密钥。首次安装只运行一个实例。

**已有 app.env 但没有用户** 时，保留原连接和两把密钥，在 `app.env` 增加 `Setup__UseExisting=true`，重新创建应用容器并按上面的方法读取凭证。向导只创建首个管理员，已有用户会拒绝创建。完成后可移除此开关，继续保留原配置。已有用户的部署无需开启。

### 升级

从 `docker run` 切换到 Compose 时，先确认连接的是原数据库和 Redis，再停止旧应用容器释放端口。

1. 备份 PostgreSQL 和现有配置。沿用原 Compose 项目名、数据卷及 `Vault__Key`。从旧版多密钥配置迁移时，先阅读[凭据库升级说明](docs/configuration.md#account-vault)。
2. 使用外部配置且首次升级到加密 API 时，在 `app.env` 中新增 `Transport__WrappingKey`。单独运行 `openssl rand -base64 32` 生成，已配置则保留。所有应用实例使用同一个值。
3. 确认镜像版本后更新应用。在原部署目录执行。若首次部署指定了项目名，两条 Compose 命令都要沿用相同的 `-p` 参数。使用本地构建时跳过 `pull`。

```sh
docker compose pull accounts-lens
docker compose up -d --wait accounts-lens
curl -fsS http://localhost:8080/health/ready
```

`/api/v1` 已强制[双向加密](specs/backend/transport.md)。同步升级所有实例和第三方调用方，刷新旧页面并验证登录、解锁和凭据读取。若此前在 Redis 中明文保存过传输密钥，旧 Redis AOF 和备份仍可能保留这些密钥。

### HTTPS 与反向代理

默认仅监听本机 `127.0.0.1:8080`。生产环境通过 HTTPS 对外提供服务，将站点和 `/api/` 一起转发到该端口。转发 `/setup` 及其子路径，保留安装请求的 Origin 和 X-Setup-Token，禁止记录该请求头和正文。保留原始 Host、路径、查询串和 `X-AL-*` 请求及响应头。入口代理应覆盖客户端提供的转发头。详见[可信代理配置](docs/configuration.md#trusted-reverse-proxies)。

## ⚙️ 环境变量

`.env` 由 Compose 读取。可设置 `ACCOUNTS_LENS_IMAGE` 固定镜像版本，或用 `ACCOUNTS_LENS_PORT` 修改本机端口。修改端口后同步调整代理和健康检查地址。

`app.env` 注入应用容器。也可通过部署平台的密钥管理服务提供相同变量。下表中连接和密钥的必填要求适用于外部配置模式。向导安装完成后，轮换数据库或 Redis 密码时可在 `app.env` 用对应连接变量覆盖卷内设置并重建容器。覆盖值需持续保留，移除后恢复卷内原值。通行密钥来源也可覆盖。请勿覆盖向导生成的两把密钥。

| 变量 | 用途 |
| --- | --- |
| `Setup__Directory` | 安装状态和密钥目录，镜像默认为 `/app/data`，必须持久化。 |
| `Setup__UseExisting` | 显式使用已有外部配置创建首个管理员。 |
| `ConnectionStrings__Postgres` | 必填。数据库用户需要迁移权限。 |
| `ConnectionStrings__Redis` | 必填。填写 Redis 地址和认证信息。限制访问，避免提前淘汰防重放记录。 |
| `Vault__Key` | 凭据库和登录 TOTP 使用的长期密钥。丢失后无法解密已有数据。 |
| `Transport__WrappingKey` | 必填。加密 Redis 中的临时传输密钥。必须是独立的 32 字节 Base64 密钥，复用 `Vault__Key` 会导致启动失败。 |
| `Transport__LifetimeSeconds` | 临时传输密钥有效期，默认 900 秒，范围 30–86400 秒。 |
| `RateLimit__TransportPermitLimit` | 每实例、每 IP 每分钟的 API 请求上限，默认 300。 |
| `Passkeys__Origin` | 启用通行密钥时填写完整公开来源，如 `https://accounts.example.com`，不带末尾斜杠。 |
| `ReverseProxy__Enabled`、`ReverseProxy__KnownProxies__0` | 按真实客户端 IP 限流时，设为 `true` 并填写应用实际看到的代理 IP。 |
| `Auth__TrustedOrigins__0` | 额外信任的前端来源。同源部署通常无需设置。 |

## 快速开始

本地开发见[开发配置](docs/configuration.md#local-development)，构建和测试见[仓库指南](AGENTS.md)。推送 `vX.Y.Z` 标签会触发[镜像发布流水线](.github/workflows/docker.yml)，发布版本标签并更新 `latest`。

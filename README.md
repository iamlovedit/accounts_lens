# Accounts Lens

自托管的账号凭据库，集中管理账号、密码、TOTP 和 SSH 密钥，支持通行密钥登录。

## Docker 单镜像部署

**GHCR 镜像**　`ghcr.io/iamlovedit/accounts_lens:latest`

前端和 API 共用一个镜像，支持 `linux/amd64` 和 `linux/arm64`。[compose.yaml](compose.yaml) 同时启动 PostgreSQL 17 和 Redis 7。需要 Docker Compose 2.30+ 和 OpenSSL。

以下配置对应当前源码。部署前请在 [GitHub Packages](https://github.com/iamlovedit/accounts_lens/pkgs/container/accounts_lens) 确认目标版本。

### 首次部署

**生产环境没有默认账号，也没有首个用户创建入口**，登录需要数据库中已有用户。本地试用见[快速开始](#快速开始)。

在 `compose.yaml` 所在目录执行。下面的命令生成两份仅当前用户可读写的配置文件。已有部署请直接看[升级](#升级)，**不要重新生成凭据库密钥**。

```sh
(
  set -euC
  umask 077
  if [ -e .env ] || [ -e app.env ]; then
    echo '已有配置文件，请检查后按升级步骤操作。' >&2
    exit 1
  fi

  pg=$(openssl rand -hex 24)
  redis=$(openssl rand -hex 24)
  vault=$(openssl rand -base64 32)
  transport=$(openssl rand -base64 32)

  cat > .env <<EOF
POSTGRES_PASSWORD=$pg
REDIS_PASSWORD=$redis
EOF

  cat > app.env <<EOF
ConnectionStrings__Postgres=Host=postgres;Database=accounts-lens;Username=postgres;Password=$pg
ConnectionStrings__Redis=redis:6379,password=$redis
Vault__Key=$vault
Transport__WrappingKey=$transport
EOF
)
```

要运行尚未发布的改动，可在仓库根目录执行 `docker build -t accounts-lens:local .`，并在启动前将 `ACCOUNTS_LENS_IMAGE=accounts-lens:local` 写入 `.env`。

妥善备份两份配置，将密钥备份与数据库分开保存。不要提交配置文件或公开完整的 Compose 配置输出。

```sh
docker compose -p accounts_lens up -d --wait
curl -fsS http://localhost:8080/health/ready
```

启动时自动执行数据库迁移。就绪检查返回 HTTP 200 后可访问[首页](http://localhost:8080/)。

### 升级

从 `docker run` 切换到 Compose 时，先确认连接的是原数据库和 Redis，再停止旧应用容器释放端口。

1. 备份 PostgreSQL 和现有配置。沿用原 Compose 项目名、数据卷及 `Vault__Key`。从旧版多密钥配置迁移时，先阅读[凭据库升级说明](docs/configuration.md#account-vault)。
2. 首次升级到加密 API 时，在 `app.env` 中新增 `Transport__WrappingKey`。单独运行 `openssl rand -base64 32` 生成，已配置则保留。所有应用实例使用同一个值。
3. 确认镜像版本后更新应用。以下命令适用于仓库镜像和项目名 `accounts_lens`。使用本地构建时跳过 `pull`。

```sh
docker compose -p accounts_lens pull accounts-lens
docker compose -p accounts_lens up -d --wait accounts-lens
curl -fsS http://localhost:8080/health/ready
```

`/api/v1` 已强制[双向加密](specs/backend/transport.md)。同步升级所有实例和第三方调用方，刷新旧页面并验证登录、解锁和凭据读取。若此前在 Redis 中明文保存过传输密钥，旧 Redis AOF 和备份仍可能保留这些密钥。

### HTTPS 与反向代理

默认仅监听本机 `127.0.0.1:8080`。生产环境通过 HTTPS 对外提供服务，将站点和 `/api/` 一起转发到该端口。保留原始 Host、路径、查询串和 `X-AL-*` 请求及响应头。入口代理应覆盖客户端提供的转发头。详见[可信代理配置](docs/configuration.md#trusted-reverse-proxies)。

## ⚙️ 环境变量

`.env` 由 Compose 读取。可设置 `ACCOUNTS_LENS_IMAGE` 固定镜像版本，或用 `ACCOUNTS_LENS_PORT` 修改本机端口。修改端口后同步调整代理和健康检查地址。

`app.env` 注入应用容器。也可通过部署平台的密钥管理服务提供相同变量。

| 变量 | 用途 |
| --- | --- |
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

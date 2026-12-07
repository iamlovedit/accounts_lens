# Accounts Lens

自托管的账号凭据库，集中管理账号、密码、TOTP 和 SSH 密钥，支持通行密钥登录。

## Docker 单镜像部署

**GHCR 镜像地址** `ghcr.io/iamlovedit/accounts_lens:latest`

🐳 前端和 API 共用一个镜像，支持 `linux/amd64` 和 `linux/arm64`。仓库的 `compose.yaml` 一并启动应用、PostgreSQL 17 和 Redis 7，需要 Docker Compose 2.30 或以上版本。[GitHub Packages](https://github.com/iamlovedit/accounts_lens/pkgs/container/accounts_lens)

首次部署时，在仓库根目录执行 `cp .env.example .env`，设置 `POSTGRES_PASSWORD` 和 `REDIS_PASSWORD`。再创建 `app.env`，填入相同的数据库和 Redis 凭据。

```dotenv
ConnectionStrings__Postgres=Host=postgres;Database=accounts-lens;Username=postgres;Password=<POSTGRES_PASSWORD>
ConnectionStrings__Redis=redis:6379,password=<REDIS_PASSWORD>
Vault__Key=<32 字节密钥的 Base64 值>
```

```sh
chmod 600 .env app.env
docker compose -p accounts_lens up -d --wait
curl -fsS http://localhost:8080/health/ready
```

就绪后访问 [首页](http://localhost:8080/)。应用启动时会迁移数据库。Production 使用数据库中的已有用户，当前版本尚无生产环境的首个用户初始化入口。

从旧的 `docker run` 部署切换时，先停止旧应用容器以释放端口，并沿用原 Compose 项目名、数据库和密钥。对外服务请使用 HTTPS 反向代理。[部署与代理配置](docs/configuration.md#deployment)

发布新镜像时，先推送提交，再单独推送 `vX.Y.Z` 标签。流水线同时更新 `ghcr.io/iamlovedit/accounts_lens:latest`。[Docker 发布流水线](.github/workflows/docker.yml)

## ⚙️ 环境变量

`.env` 供 Compose 配置依赖，也可用 `ACCOUNTS_LENS_IMAGE` 和 `ACCOUNTS_LENS_PORT` 指定镜像和本机端口。应用变量通过 `app.env` 或部署平台的密钥管理注入。

| 应用变量 | 用途 |
| --- | --- |
| `ConnectionStrings__Postgres` | 必填。完整的 PostgreSQL 连接串，数据库用户须有执行迁移的权限。 |
| `ConnectionStrings__Redis` | 必填。Redis 地址和认证信息。 |
| `Vault__Key` | 凭据库和站点登录 TOTP 共用的密钥。首次可用 `openssl rand -base64 32` 生成。重启、升级和恢复时沿用原密钥，并将备份与数据库分开保存。 |
| `Passkeys__Origin` | 可选。启用通行密钥的公开 HTTPS 来源，例如 `https://accounts.example.com`，不带结尾斜杠。 |
| `Auth__TrustedOrigins__0` | 可选。为不同源的前端添加受信任来源。同源部署通常无需设置。 |
| `ReverseProxy__Enabled`、`ReverseProxy__KnownProxies__0` | 需要接收反向代理转发头时，将前者设为 `true`，后者填实际代理 IP。 |

## 快速开始

🛠️ 开发环境的依赖和用户凭据见[本地开发配置](docs/configuration.md#local-development)，构建和测试命令见[仓库指南](AGENTS.md)。

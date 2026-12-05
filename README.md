# Accounts Lens

Accounts Lens 的模板基线为 [dotnet-react-template @ 8af8489](https://github.com/iamlovedit/dotnet-react-template/tree/8af8489d2bc71a5fa7723ee3c055aa831309c53c)。后端采用 .NET 10 Minimal API、PostgreSQL 和 Redis，前端采用 React 19 和 TypeScript。项目提供 Cookie Session 认证、登录限流、[数据库事务封装](docs/transactions.md)、健康检查、结构化日志和幂等请求。后端业务代码按职责组织在 `AccountsLens.Application` 的 `Endpoints/`、`Services/`、`Persistence/` 等目录中。

## 依赖

- .NET SDK 10.0.401 或兼容的 .NET 10 SDK
- Node.js 24+
- pnpm 11+
- Docker Desktop（用于本地 PostgreSQL 和 Redis）
- PowerShell 7（用于重命名回归和依赖恢复验证）

可选启用[通行密钥](docs/configuration.md#passkeys)，用于登录和凭据库二次解锁。在「个人主页」的「密码管理」中添加和管理通行密钥。

## 快速开始

```sh
cp .env.example .env
# 启动依赖前，先在 .env 中设置本地 PostgreSQL 和 Redis 密码。
docker compose up -d postgres redis
dotnet user-secrets set --project src/backend/AccountsLens.Application "ConnectionStrings:Postgres" "Host=localhost;Port=5432;Database=accounts-lens;Username=postgres;Password=<POSTGRES_PASSWORD>"
dotnet user-secrets set --project src/backend/AccountsLens.Application "ConnectionStrings:Redis" "localhost:6379,password=<REDIS_PASSWORD>"
dotnet run --project src/backend/AccountsLens.Application --launch-profile http
```

首次登录前，按[本地配置](docs/configuration.md)设置开发管理员邮箱、密码和凭据库密钥，再启动后端。已有用户可直接使用自己的邮箱登录。未配置凭据库密钥时，账号接口返回 503。

另开一个终端启动前端：

```sh
cd src/frontend
pnpm install --frozen-lockfile
pnpm dev
```

后端默认监听 `http://localhost:5142`，前端默认监听 `http://localhost:5173`。健康检查为 `/health/live`、`/health/ready`，Development 环境的 API 文档为 `/openapi/v1.json` 和 `/swagger`。完整配置说明见 [docs/configuration.md](docs/configuration.md)。

## Docker 单镜像部署

镜像默认以 Production 运行，由 ASP.NET Core 在同一端口提供 React 页面、`/api` 和健康检查。运行时无需 Node.js。PostgreSQL 和 Redis 6.2+ 独立运行。

从 [GitHub Packages](https://github.com/iamlovedit/accounts_lens/pkgs/container/accounts_lens) 选择版本，运行 `docker pull ghcr.io/iamlovedit/accounts_lens:<版本>`。私有镜像须先使用有读取权限的凭据登录 `ghcr.io`。也可在仓库根目录执行 `docker build -t accounts-lens:local .` 本地构建。

向 GitHub 推送 `v<主版本>.<次版本>.<修订号>` 标签即可触发 [Docker 发布流水线](.github/workflows/docker.yml)。两种架构的镜像均通过启动检查后，流水线发布同名 GHCR 标签，支持 `linux/amd64` 和 `linux/arm64`。

复用本仓库 Compose 依赖时，先按快速开始配置 `.env`，再准备仅本机可读的 `app.env`。将以下占位值替换为实际配置，数据库名、用户名和密码与 Compose 保持一致。

```dotenv
ConnectionStrings__Postgres=Host=postgres;Database=accounts-lens;Username=postgres;Password=<数据库密码>
ConnectionStrings__Redis=redis:6379,password=<Redis密码>
```

使用凭据库时，另通过密钥管理系统或环境变量注入 `Vault__Key`，并按[配置说明](docs/configuration.md#account-vault)备份密钥。

```sh
docker compose up -d --wait postgres redis
docker run -d --name accounts-lens --network accounts_lens_default \
  --env-file app.env -p 127.0.0.1:8080:8080 accounts-lens:local
```

使用 GHCR 镜像时，将命令末尾的 `accounts-lens:local` 替换为拉取的镜像引用。如修改过 Compose 项目名，请相应替换网络名。访问 [首页](http://localhost:8080/) 和[就绪检查](http://localhost:8080/health/ready)。启动会自动迁移数据库，Production 不创建开发账号。对外部署时请使用 HTTPS，并按配置说明设置可信反向代理。

## 常用命令

```sh
dotnet restore src/backend/AccountsLens.slnx
dotnet build src/backend/AccountsLens.slnx
dotnet test src/backend/AccountsLens.slnx

cd src/frontend
pnpm contracts:check
pnpm format:check
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
pnpm build
```

后端 Debug 构建后，运行 `pwsh -File scripts/verify-recovery.ps1` 可在临时容器中验证 PostgreSQL 和 Redis 中断及恢复。完整检查见[验证与交付](specs/validation.md)。

启动时，后端会对配置的数据库执行待处理的迁移。账号凭据库 API 及验收条件见 [账号凭据库规格](specs/features/vault.md)。

## 目录

- `src/backend/AccountsLens.Application`：API、认证、应用服务、持久化和基础设施
- `src/backend/AccountsLens.Contracts`：后端与前端共享的公开契约
- `src/backend/AccountsLens.ContractGenerator`：直接复用后端序列化配置的枚举生成工具
- `src/backend/AccountsLens.Application.Tests`：后端单元、宿主和基础设施测试
- `src/frontend/src/lib`：请求、错误和服务端状态基础设施
- `src/frontend/src/generated`：从 C# 契约枚举生成的 TypeScript 类型
- `specs`：行为规范和验收标准

不要把真实密码写入跟踪文件或日志。账号凭据明文由经二次验证的查看接口返回。部署环境通过环境变量或密钥管理系统提供完整连接字符串。

登录限流和代理配置见 [API 设计](specs/backend/api-design.md)和[基础设施](specs/backend/infrastructure.md)。升级通用幂等中间件时，先等待旧实例的写入完成，再切换版本。详见[升级说明](docs/configuration.md#idempotency-upgrades)。

前端提供欢迎页、路由错误页、请求封装和缓存。账号凭据库目前通过后端 API 使用。集成测试变量、跳过条件和工具依赖见[仓库操作说明](AGENTS.md)。

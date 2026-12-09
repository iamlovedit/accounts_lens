FROM node:24-alpine AS frontend
WORKDIR /web
COPY src/frontend/package.json src/frontend/pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY src/frontend/ ./
RUN pnpm build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS backend
WORKDIR /src
COPY global.json ./
COPY src/backend/AccountsLens.Contracts/*.csproj AccountsLens.Contracts/
COPY src/backend/AccountsLens.Application/*.csproj AccountsLens.Application/
RUN dotnet restore AccountsLens.Application/AccountsLens.Application.csproj
COPY src/backend/ ./
RUN dotnet publish AccountsLens.Application/AccountsLens.Application.csproj -c Release --no-restore -o /publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
RUN mkdir logs data && chown app:app logs data && chmod 700 data
ENV Setup__Directory=/app/data
VOLUME ["/app/data"]
COPY --from=backend /publish/ ./
COPY --from=frontend /web/dist/ ./wwwroot/
USER app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=6s --start-period=60s --retries=3 \
    CMD ["bash", "-ec", "exec 3<>/dev/tcp/127.0.0.1/8080; printf 'GET /health/ready HTTP/1.0\\r\\nHost: localhost\\r\\n\\r\\n' >&3; read -r protocol status rest <&3; test \"$status\" = 200"]
ENTRYPOINT ["dotnet", "AccountsLens.Application.dll"]

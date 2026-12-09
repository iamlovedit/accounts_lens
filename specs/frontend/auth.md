# 前端认证

安装期间由独立服务提供[首次部署](../features/setup.md)页面，完成后才进入本站身份恢复流程。

## 浏览器 Cookie Session

会话创建、Cookie 属性、登出失效和服务端来源校验见[认证与会话](../backend/api-design.md#认证与会话)。模板提供失效回调，接入登录模块时按下表验收。

| 场景 | 前端行为 |
| --- | --- |
| 登录成功 | 响应数据仅含当前身份。身份保存在内存，Cookie 原文不得进入 JavaScript 可读存储、响应正文、URL 或日志 |
| 应用启动 | 携带 Cookie 请求 `/api/v1/auth/me` 恢复身份 |
| 主动登出 | 调用后端登出接口，清除内存身份和本地缓存 |
| 会话失效 | 通过 `AppProviders.onSessionExpired` 清除身份并返回登录页。触发条件、缓存清理与并发处理见[请求错误处理](state-and-data.md#请求错误处理) |

密码登录需要 [TOTP](../features/login-totp.md) 时，先完成验证码验证再恢复身份。登录或身份恢复成功后，在恢复受保护查询前调用 `resetSessionExpiration(queryClient)`。验收时连续经历两次会话失效，每次只提示并跳转一次。

## 浏览器安全

- 使用 React 默认转义展示用户输入。`dangerouslySetInnerHTML` 仅允许用于经 DOMPurify 清洗的内容。通过 CSP 响应头限制脚本来源。
- 自定义请求头和 JSON 正文不能替代服务端 CSRF 校验。删除重要资源、修改密码等敏感操作须二次确认。

通行密钥登录、管理及解锁遵循[通行密钥](../features/passkeys.md)。两种登录方式共用身份恢复和清理流程。

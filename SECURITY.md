# 安全策略

## 支持的版本

安全问题以当前主分支和最新发布版本为维护目标。源码中的修复需要构建并发布新版本后才会进入发行包；下表表示维护范围，不表示某个已下载的版本包含后续修复。

| 版本 | 支持 |
| --- | --- |
| 0.8.x | 是 |
| < 0.8 | 否 |

## 设计边界

DevDeck 是本地工具，默认只监听 `127.0.0.1`：

- 页面 HTML 会注入本次服务启动生成的令牌；首页本身不要求令牌
- 除 `GET /api/health` 外，API 要求启动令牌；普通请求使用 `X-DevDeck-Token`，SSE 与直接下载可使用查询参数 `token`
- API 校验 `Host`、提供的 `Origin` 与 `Sec-Fetch-Site`；写操作还校验 `Content-Type`
- 写操作只接受 `application/json`
- 服务拒绝非本机 Host，降低 DNS rebinding 风险
- 未提供远程访问、账号体系或云同步；启用 Webhook 后，端口变化事件会发往配置的 HTTP(S) 地址
- 本机能够读取首页的进程也能取得令牌，因此启动令牌不能用于隔离同一用户下的恶意进程

如果自行修改绑定地址、反向代理或加入远程访问，请自行补充认证、TLS 与网络隔离。

## 报告问题

请通过 GitHub Security Advisories 私下报告：

https://github.com/xuange-hu/devdeck/security/advisories/new

报告时请包含：

- 受影响版本
- 复现步骤或最小请求
- 预期行为与实际行为
- 是否可在默认配置下触发

在修复发布前，请不要公开可直接利用的细节。
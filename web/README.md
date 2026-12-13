# 墨鲤网页端

此目录包含 Vue 前端、云工作区接口及 S3 兼容存储适配器。使用 Node.js 24 和 npm。入口在 `moli-web/`，前端产物由构建命令生成。

## 前端与本地测试

在本文件所在目录执行以下命令。

```sh
cd moli-web
npm ci --ignore-scripts
npm run build
node --test cloud-sync.test.cjs tests/*.test.mjs
cd ..
node --test storage-adapter/*.test.cjs deploy/*.test.cjs
```

在 `moli-web/` 中执行 `npm run dev`，开发页面默认位于 `http://127.0.0.1:5178/`。没有配套服务时，登录和云端业务无法使用。

| 进程 | 配置 | 作用 |
| --- | --- | --- |
| Vite | `MOLI_MEMBERSHIP_ORIGIN` | 会员代理目标，默认指向本机 8787 端口 |
| Vite | `MOLI_WORKSPACE_ORIGIN` | 云工作区代理目标，默认指向本机 8790 端口 |
| 网页服务 | `MOLI_MEMBERSHIP_URL` | 服务端向会员系统核验登录态的根地址，须能访问其 `/api/me` |
| 网页服务 | `MOLI_DIST_DIR` | 已构建的 `moli-web/dist` 绝对路径 |
| 网页服务 | `MOLI_STORAGE_SECRET_FILE` | 仓库外的只读存储配置文件绝对路径 |

## 自行部署

在仓库外单独准备服务端存储配置文件，按每行一个 `名称=值` 填写 `MOLI_S3_ENDPOINT`、`MOLI_S3_REGION`、`MOLI_S3_BUCKET`、`MOLI_S3_ACCESS_KEY`、`MOLI_S3_SECRET_KEY`。根据存储提供方要求设置 `MOLI_S3_PATH_STYLE`。凭据仅供服务端进程读取，不要写入网页源码或前端构建变量。

设置上述网页服务变量后，从本目录执行 `node deploy/server-prod.cjs`。如需按 Dockerfile 构建，先生成前端产物，再以本目录为构建上下文。运行时在容器外提供密钥文件。网关还需将会员请求路由至已部署的会员服务。

此包独立于桌面端，不含真实桶配置、工作区内容、云端账号、服务器连接工具或生产发布流程。保留账户状态和权益核验接口。计费、定价和收银代码不随客户端分发。第三方组件各自的许可声明继续适用，仓库未指定新的项目授权条款。


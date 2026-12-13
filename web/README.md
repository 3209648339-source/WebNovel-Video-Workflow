[墨鲤首页](../README.md) / 网页端

# 墨鲤网页端 · Vue 3 + TypeScript

`moli-web` 提供创作界面，`deploy` 提供静态网页托管和云工作区接口，`storage-adapter` 负责读写 S3 兼容存储。你可以只构建前端和运行测试。要保存在线作品，还需部署账号服务与存储服务。

## 先看到登录页

使用 Node.js 24 和 npm，在本文件所在的 `web` 目录打开终端。

```sh
cd moli-web
npm ci --ignore-scripts
npm run dev
```

在浏览器打开 [本机网页](http://127.0.0.1:5178/)，页面会显示「欢迎归来」。如端口已占用，以终端输出为准。按 Ctrl+C 停止开发服务器。需要免登录练习时，打开[《雾灯》](../docs/quickstart.md)。

## 构建与测试

接着在 `web/moli-web` 目录执行。最后一行在 `web` 下运行。

```sh
npm run build
node ./node_modules/typescript/bin/tsc --noEmit
node --test cloud-sync.test.cjs tests/*.test.mjs
cd ..
node --test storage-adapter/*.test.cjs deploy/*.test.cjs
```

产物在 `moli-web/dist` 下。可在 `moli-web` 中执行 `npm run preview` 预览静态页面。构建和测试可在没有真实账号或云端凭据的环境里进行。

## 开发代理和网页服务如何配合？

开发时，浏览器将请求发给 Vite，由[代理配置](moli-web/vite.config.ts)根据路径分流。下表前两项是启动 Vite 前设置的进程环境变量，后四项由 [server-prod.cjs](deploy/server-prod.cjs) 读取。

| 进程 | 环境变量 | 默认值 | 用途 |
| --- | --- | --- | --- |
| Vite | `MOLI_WORKSPACE_ORIGIN` | `http://127.0.0.1:8790` | 转发 `/reignix/api/web-storage` 开头的请求，保留路径 |
| Vite | `MOLI_MEMBERSHIP_ORIGIN` | `http://127.0.0.1:8787` | 转发其余 `/reignix` 请求，包括登录和模型接口 |
| 网页服务 | `MOLI_MEMBERSHIP_URL` | `http://127.0.0.1:8787` | 内部核验地址，进程会在该地址后追加 `/api/me` |
| 网页服务 | `MOLI_DIST_DIR` | `/app/dist` | 构建产物目录的绝对路径 |
| 网页服务 | `MOLI_STORAGE_SECRET_FILE` | `/run/secrets/storage.env` | 仓库外、只供服务进程读取的存储配置文件 |
| 网页服务 | `PORT` | `8790` | 服务监听端口 |

**先检查路径再检查账号。** 浏览器访问 `/reignix/api/me`，网页服务内部请求 `/api/me`。这两条路径需要各自能到达兼容的账号服务。开发服务器启动时也会请求公告、公共设置和更新信息。未启动配套服务时，这几项报代理错误仍可能正常显示登录页。

## 自行部署

1. 构建前端。为网页服务准备只读配置文件，每行使用 `名称=值`。配置 `MOLI_S3_ENDPOINT`、`MOLI_S3_REGION`、`MOLI_S3_BUCKET`、`MOLI_S3_ACCESS_KEY`、`MOLI_S3_SECRET_KEY`。`MOLI_S3_PATH_STYLE` 默认启用，按存储提供方要求设为 `false` 可关闭。
2. 设置上表网页服务的路径和内部地址。在 `web` 目录执行 `node deploy/server-prod.cjs`。服务监听 `0.0.0.0`，请在受控网络中运行，按需配置访问范围。
3. 在网关把 `/reignix/api/web-storage/*` 交给网页服务，其他 `/reignix/*` 请求交给对应的账号、模型或更新服务。静态资源由网页服务提供。Vite 开发代理只在开发期间生效。
4. 请求 `GET /healthz`，确认服务返回 `ok: true`。再用独立测试账号写入一份测试作品，重新打开确认读回。健康检查只验证服务响应，不能证明账号和存储已接通。

也可在前端构建后，从 `web` 目录运行 `docker build -f deploy/Dockerfile -t moli-web .`，参见 [Dockerfile](deploy/Dockerfile)。容器启动时单独挂载只读存储配置。容器里的回环地址指向容器自己，账号服务在其他容器时请配置可达的内部地址。

**不要把存储密钥写入网页源码、Vite 前端变量、镜像或仓库。** 本目录不提供生产账号、会员与计费后端或模型服务。第三方组件沿用原许可。

[界面和接口索引](../docs/architecture.md)　·　[云同步逻辑](moli-web/src/services/cloudSync.ts)　·　[存储适配器](storage-adapter)　·　[MIT 许可](../LICENSE)

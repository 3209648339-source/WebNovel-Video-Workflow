[墨鲤首页](../README.md) / 开发指南

# 从干净的源码开始

只想看创作流程，可以直接打开[离线分镜练习](quickstart.md)。下面的命令用于开发客户端。两端有各自的 `package.json` 和锁文件，**在对应的子目录安装依赖**。

## 准备目录

使用 Node.js 24 和 npm。Windows 上若要开发桌面端，先在非系统盘打开终端，避开 C 盘和 Windows 所在盘。确保源码旁边可以创建缓存目录。

```sh
node --version
npm --version
git clone https://github.com/3209648339-source/WebNovel-Video-Workflow.git
cd WebNovel-Video-Workflow
```

如果已经[下载 ZIP](https://github.com/3209648339-source/WebNovel-Video-Workflow/archive/refs/heads/main.zip)，解压并进入能同时看到 `desktop`、`web`、`examples` 的目录即可。下面两个小节各自在仓库根目录打开一个新终端。首次安装依赖需要访问包源。

## 跑通网页端

```sh
cd web/moli-web
npm ci --ignore-scripts
npm run build
node ./node_modules/typescript/bin/tsc --noEmit
node --test cloud-sync.test.cjs tests/*.test.mjs
cd ..
node --test storage-adapter/*.test.cjs deploy/*.test.cjs
cd moli-web
npm run dev
```

构建结果在 `web/moli-web/dist/`。类型检查通过时通常没有输出。两次测试分别覆盖界面与同步逻辑、存储与网页服务。最后一条命令保持运行，打开终端显示的地址，默认是 [127.0.0.1:5178](http://127.0.0.1:5178/)。用 Ctrl+C 停止。

**看到登录页后**，如果只做本地构建和单元测试，可以到此为止。要继续登录、同步或调用模型，请按[网页端配置说明](../web/README.md)接入兼容服务。`npm run preview` 只用于查看已构建的静态页面，默认端口 4178。

## 跑通桌面端

```sh
cd desktop
npm ci --ignore-scripts
npm run check:structure
npm test
```

这组命令检查目录约束并运行 Node 测试，不要求下载 Electron 二进制。准备启动图形界面时，在同一目录执行以下命令。

```sh
npm run postinstall
npm start
```

`postinstall` 需要联网下载 Electron。首次试用请使用单独的资料目录，避免把实验性改动写入已有作品。桌面本地服务、登录地址和媒体工具的具体配置见[桌面端指南](../desktop/README.md)。

## 按改动缩小验证范围

| 改了什么 | 工作目录 | 最短检查 |
| --- | --- | --- |
| 网页章节导入 | `web/moli-web` | `node --test tests/writing-studio.test.mjs tests/script-studio.test.mjs` |
| 云端读写与版本冲突 | `web/moli-web` | `node --test cloud-sync.test.cjs` |
| 对象存储 | `web` | `node --test storage-adapter/*.test.cjs deploy/*.test.cjs` |
| 桌面端创作工作流 | `desktop` | `npm test` |
| 离线练习 | `examples` | 用浏览器打开 `fog-light.html`，按[练习步骤](quickstart.md)修改时长并检查导出的两条字幕 |

## 常见问题

| 现象 | 先检查哪里 |
| --- | --- |
| `npm` 找不到 `package.json` | 进入 `desktop` 或 `web/moli-web`，根目录没有统一安装命令。 |
| `node:sqlite` 无法载入 | 检查终端中 `node --version` 的实际输出，使用 Node.js 24 再试。 |
| 出现 `must be on a non-system drive` | 将桌面端源码和产物目录放到可写的非系统盘，检查 `REIGNIX_ARTIFACT_ROOT` 是否指回了源码。 |
| 找不到 Electron 可执行文件 | 进入 `desktop` 确认 `npm run postinstall` 成功，先排查下载失败。 |
| 页面能打开，登录请求失败 | 检查开发代理配置和账号服务的可用性。静态页面构建不验证登录。 |
| 网页端能登录，云工作区仍报错 | 检查工作区代理、内部账号核验地址及服务端存储配置。不要在浏览器里填写存储密钥。 |

[按功能查找源码](architecture.md)　·　[贡献指南](../CONTRIBUTING.md)　·　[安全说明](../SECURITY.md)

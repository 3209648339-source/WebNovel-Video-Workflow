[墨鲤首页](../README.md) / 桌面端

# 墨鲤桌面端 · Electron

当前目录对应桌面端源码 2.6.2。桌面端在本机管理创作资料，通过本地服务连接编辑器、媒体工具和模型适配器。想先看创作流程，请打开[《雾灯》离线练习](../docs/quickstart.md)。

## 本地检查

使用 Node.js 24 和 npm。在 Windows 上，把仓库放在 C 盘及系统盘以外的可写盘符。终端进入本文件所在的 `desktop` 目录。

```sh
npm ci --ignore-scripts
npm run check:structure
npm test
```

检查通过时，最后的测试汇总应显示 `fail 0`。这一步不要求账号、模型密钥或 Electron 运行时。

## 打开桌面界面

继续在 `desktop` 里执行。第一条命令会联网下载 Electron。

```sh
npm run postinstall
npm start
```

桌面端会保留登录和权益校验。公开包不附带会员服务、账号或模型额度。只需研究界面时，可从 [app/ui](app/ui) 入手。

## 资料和配置放在哪里？

| 设置 | 默认行为 | 何时修改 |
| --- | --- | --- |
| `SJ_DATA_DIR` | 图形版默认使用系统应用数据目录下的 `Moli-Source-Profile` | 想隔离调试数据时，启动前指定仓库外的独立空目录，使用绝对路径。 |
| `REIGNIX_ARTIFACT_ROOT` | 缓存、临时数据和构建产物默认写到 `desktop` 同级的 `desktop-artifacts` | 另选可写目录时，使用绝对路径，保持与源码目录互不包含。 |
| `REIGNIX_SERVER_ORIGIN` | 默认地址以 `.invalid` 为域名后缀，无法访问线上服务 | 连接自建的兼容账号服务时，提供完整 HTTPS 根地址，包含部署路径，勿附加账号、密码或查询参数。 |

以上为进程环境变量。默认登录地址及校验见 [membership-origin.cjs](app/core/membership-origin.cjs)。单独运行 `npm run serve` 时必须先设置 `SJ_DATA_DIR`。服务默认选择空闲端口，以终端输出的 `baseUrl` 为准。请勿让两个进程同时操作同一份创作资料。

## 我想改一个功能

| 想定位的行为 | 从哪里看 |
| --- | --- |
| 启动、窗口与本地请求 | [Electron 入口](app/main.cjs) · [独立服务](app/server.cjs) · [请求处理](app/core/http.cjs) |
| 写作台如何处理章节 | [编辑界面](app/ui/writing-ui.js) · [写作逻辑](app/core/writing.cjs) |
| 剧本如何成为分镜 | [分镜界面](app/ui/video-plan.js) · [剧本与视频](app/core/screenplay-video.cjs) |
| 音视频与剪辑 | [剪辑界面](app/ui/video-edit-ui.js) · [媒体处理](app/core/video-processing.cjs) · [可选依赖](vendor/README.md) |
| 开发与测试 | [命令定义](scripts/development.cjs) · [路径规则](scripts/project-paths.cjs) · [测试用例](tests) |

仓库没有捆绑 FFmpeg、FFprobe、转写模型或生产更新签名。需要媒体处理时先读[组件说明](vendor/README.md)。运行源码、打包安装程序和发布签名更新是三个独立步骤。

[开发指南](../docs/development.md)　·　[贡献前检查](../CONTRIBUTING.md)　·　[MIT 许可](../LICENSE)　·　[第三方声明](app/resources/research/THIRD_PARTY_NOTICES.md)

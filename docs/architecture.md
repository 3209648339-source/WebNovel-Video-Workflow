[墨鲤首页](../README.md) / [开发指南](development.md) / 代码导航

# 从用户操作找到代码

假设有人反馈“小说导进去了，视频工坊却没有剧本”。先看作品从哪个按钮传到哪里，再判断丢失的是参考原文、分集正文还是分镜草稿。

## 一章小说怎样到达视频工坊？

| 在界面上操作 | 数据经过哪里 | 应该看到什么 |
| --- | --- | --- |
| 选中章节，点「一键导入剧本台改短剧」 | [WritingStudioView.vue](../web/moli-web/src/components/WritingStudioView.vue) 发出 `send-to-script` | 事件携带书名、章名和正文 |
| 确认使用当前剧本 | [App.vue](../web/moli-web/src/App.vue) 的 `handleSendToScript` 检查本地剧本，设置 `scriptSeed` | 右侧参考栏出现章节内容，已有分集正文保留 |
| 编辑本集，点「前往视频创作工坊」 | [ScriptStudioView.vue](../web/moli-web/src/components/ScriptStudioView.vue) 的 `sendToVideo` 组合剧名、集名和本集内容，发出 `go-video` | 没有正文、存在待处理候选或存储错误时，按钮不可用 |
| 切换到工坊 | [App.vue](../web/moli-web/src/App.vue) 的 `handleScriptVideo` 把剧本放入 `videoIntent` | [VideoStudioView.vue](../web/moli-web/src/components/VideoStudioView.vue) 显示分镜规划输入框，等待用户核对 |

用[《雾灯》的界面截图](quickstart.md)逐步对照。互动剧若已选分支，送往视频工坊的内容会保留对应选项。离线练习独立于 Vue 应用，不读写正式作品。

这条流程的回归用例在 [writing-studio.test.mjs](../web/moli-web/tests/writing-studio.test.mjs)、[script-studio.test.mjs](../web/moli-web/tests/script-studio.test.mjs) 和 [video-sync.test.mjs](../web/moli-web/tests/video-sync.test.mjs)。

## 网页端怎样存作品？

[main.ts](../web/moli-web/src/main.ts) 挂载应用。[cloudSync.ts](../web/moli-web/src/services/cloudSync.ts) 负责按账号绑定工作区、收集本地快照和载入云端内容。[api.ts](../web/moli-web/src/services/api.ts) 定义请求和响应。要接入自己的服务，先读下表的调用位置。

| 请求 | 使用方 | 服务端职责 |
| --- | --- | --- |
| `POST /reignix/api/login` | `loginAccount` | 兼容的账号服务返回登录令牌与用户信息 |
| `GET /reignix/api/me` | 浏览器端会话恢复 | 账号服务核验当前用户 |
| `POST /reignix/api/assistant/complete` | 网页端助手 | 由另行部署的服务处理模型请求 |
| `GET /reignix/api/web-storage/workspace` | `loadCloudWorkspace` | 读取当前账号的工作区及版本标识 |
| `PUT /reignix/api/web-storage/workspace` | `saveCloudWorkspace` | 使用 `baseEtag` 校验保存依据的版本，避免旧内容覆盖新版本 |

仓库包含最后两条请求的[路由与认证处理](../web/deploy/server-prod.cjs)、[工作区读写](../web/storage-adapter/web-cloud-storage.cjs)及 [S3 适配器](../web/storage-adapter/rainyun-s3.cjs)。账号核验、模型推理与计费需要独立服务。接入路径见[网页端配置](../web/README.md)。

**排查同步问题时**，先确认当前登录用户与工作区一致，再检查版本标识和待同步更改。遇到冲突先备份两边的内容，避免直接清空浏览器数据。测试入口见 [cloud-sync.test.cjs](../web/moli-web/cloud-sync.test.cjs) 和 [web-cloud-storage.test.cjs](../web/storage-adapter/web-cloud-storage.test.cjs)。

## 桌面端从哪里入手？

[main.cjs](../desktop/app/main.cjs) 启动图形应用，[server.cjs](../desktop/app/server.cjs) 是独立本地服务入口。查找业务处理时，从 [StudioHost](../desktop/app/core/host.cjs) 和 [HTTP 路由](../desktop/app/core/http.cjs) 追到具体模块。桌面工作区的数据目录由桌面端管理，网页云同步不会自动接管。

| 任务 | 界面与业务入口 |
| --- | --- |
| 改榜单逻辑 | [榜单工作流](../desktop/app/core/ranking-workflows.cjs) · [网页端情报网](../web/moli-web/src/components/IntelView.vue) |
| 改写作体验 | [桌面编辑界面](../desktop/app/ui/writing-ui.js) · [章节处理](../desktop/app/core/writing.cjs) |
| 改分镜规划 | [分镜面板](../desktop/app/ui/video-plan.js) · [剧本转视频](../desktop/app/core/screenplay-video.cjs) |
| 排查剪辑和导出 | [剪辑界面](../desktop/app/ui/video-edit-ui.js) · [草稿](../desktop/app/core/video-edit-drafts.cjs) · [媒体处理](../desktop/app/core/video-processing.cjs) |

[运行本地测试](development.md)　·　[桌面端配置](../desktop/README.md)　·　[提交改动](../CONTRIBUTING.md)

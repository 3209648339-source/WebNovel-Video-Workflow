# 墨鲤 · 网文、视频一体工作流

墨鲤是给小说作者、短剧编剧和视频创作者用的创作工具。写完一章小说，可以把原文带到剧本台，改成场景和对白，再把剧本送进视频工坊规划镜头。

**[下载源码和离线练习 ZIP](https://github.com/3209648339-source/WebNovel-Video-Workflow/archive/refs/heads/main.zip)**　·　[看图上手](docs/quickstart.md)　·　[开发指南](docs/development.md)　·　[参与贡献](CONTRIBUTING.md)　·　[MIT 许可](LICENSE)

![墨鲤网页版首页，左侧是创作功能介绍，右侧是执笔的墨鲤形象](docs/images/welcome.png)

## 第一次用？试着给《雾灯》排一段 15 秒的分镜

> 末班渡船刚走，阿澈伸手关灯。墙角的电台响了。那个声音，他已经三年没听过了。  
> “阿澈，灯留着。爸还没靠岸。”

怎么让观众看出阿澈认出了这个声音？试试把镜头留在他攥紧手电的那一刻。

1. 在电脑上下载上面的 ZIP，解压后打开 `examples` 文件夹，双击 **`fog-light.html`**。浏览器会显示三张分镜卡，无需登录、安装软件或填写密钥。
2. 把第一镜的时长从 **4 秒** 改成 **6 秒**。总长变成 **17 秒**，父亲的第一句对白也会晚两秒出现。
3. 试着改一句对白，点 **导出分镜稿** 或 **导出字幕**。关闭页面前记得导出，练习页不会自动保存。

[![雾灯离线练习，按时间排列的电台特写、阿澈近景和渡口远景](docs/images/fog-light.png)](docs/quickstart.md)

[直接读分镜稿](examples/fog-light.md)　·　[查看 SRT 字幕](examples/fog-light.srt)　·　[对照原文、剧本和网页端实图](docs/quickstart.md)

**下载说明**　这里提供客户端源码和一份独立的离线练习。练习用固定插图演示分镜与字幕，不生成视频。完整客户端需要开发环境和配套服务，ZIP 里没有安装程序。

## 在墨鲤里，作品怎样一步步变成视频？

| 创作阶段 | 你可以做什么 | 进入代码 |
| --- | --- | --- |
| 找选题 | 查看小说榜单和自媒体热点，挑一个值得写的方向 | [情报网](web/moli-web/src/components/IntelView.vue) |
| 写小说 | 整理作品设定，撰写和修改章节 | [文字创作](web/moli-web/src/components/WritingStudioView.vue) |
| 改剧本 | 在原文旁边写分集剧本，标出场景、动作和对白 | [剧本台](web/moli-web/src/components/ScriptStudioView.vue) |
| 做视频 | 把剧本带入工坊规划分镜，再整理素材、配音和剪辑 | [视频工坊](web/moli-web/src/components/VideoStudioView.vue) · [剪辑](web/moli-web/src/components/VideoEditView.vue) |

<details>
<summary><b>展开看《雾灯》在网页端的三个创作界面</b></summary>

**第一步 · 在写作台选中要改编的章节**

![雾灯第一章在墨鲤写作台中的正文](docs/images/writing.png)

**第二步 · 中间写剧本，右边留着原文作参考**

![剧本台中的两个场景与原文参考](docs/images/screenplay.png)

**第三步 · 把写好的场景送到视频工坊**

![工坊已带入雾灯剧本，等待下一步分镜规划](docs/images/video.png)

截图由本仓库的网页组件加载示例内容后取得。分镜生成需要另接模型服务。

</details>

## 我该运行哪个版本？

| 目标 | 从这里开始 | 运行条件 |
| --- | --- | --- |
| 先试试分镜和字幕 | [《雾灯》图解](docs/quickstart.md) | 电脑浏览器即可，支持离线使用 |
| 开发桌面应用 | [桌面端指南](desktop/README.md) | Electron，本地工作区，媒体处理按需准备 FFmpeg 等工具 |
| 开发网页应用 | [网页端指南](web/README.md) | Vue 3 + TypeScript，云工作区另接账号服务和对象存储 |

桌面端默认在本机保存资料。网页端使用独立的云工作区，同名账号不会自动搬运两边的作品。仓库包含两个客户端及网页存储适配器。**会员和计费后端、在线账号、模型额度与存储凭据由部署方自行准备。**

## 开发者快速开始

先装好 Node.js 24 和 npm。下载解压后，在包含本文件的目录打开终端，启动网页前端。

```sh
cd web/moli-web
npm ci --ignore-scripts
npm run dev
```

打开 [本机开发页](http://127.0.0.1:5178/) 应看到登录界面。缺少账号服务时会停在这里。只想验证源码，可以直接运行[构建、类型检查与本地测试](docs/development.md)，无需真实账号。

[按功能查找源码](docs/architecture.md)　·　[提交问题或建议](https://github.com/3209648339-source/WebNovel-Video-Workflow/issues/new/choose)　·　[安全反馈](SECURITY.md)

## 许可与第三方组件

墨鲤有权授权的公开客户端代码及配套文档采用 [MIT 许可](LICENSE)。允许商用、修改和闭源再发布，分发副本或实质性部分时须保留版权和许可声明。

私有服务不在授权范围内。第三方代码、素材和模型沿用各自的许可，参见[剪映格式适配声明](desktop/app/resources/jianying-format/NOTICE.txt)、[对应许可证](desktop/app/resources/jianying-format/LICENSE)和[检索组件声明](desktop/app/resources/research/THIRD_PARTY_NOTICES.md)。

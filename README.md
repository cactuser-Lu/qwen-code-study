# Qwen Code 学习版

用 TypeScript 逐章重建一个可离线练习的 CLI Agent。课程围绕同一份入职笔记展开，最终会串起模型流、工具调用与结果回填、审批、取消和会话恢复。[架构与路线图](Qwen-Code-学习版架构与路线图.md)

参考版已完成 **第 07 章 · 单进程事件驱动编排**。前五章依次完成[单轮文本](docs/01-single-round-streaming.md)、[工具回填](docs/02-read-note-tool-loop.md)、[写入审批](docs/03-update-note-approval.md)、[取消与预算](docs/04-cancellation-and-budget.md)和[会话恢复](docs/05-session-transcript.md)。[第 06 章](docs/06-chat-completions-stream.md)走通流式 HTTP，[第 07 章](docs/07-event-driven-orchestration.md)用同一组场景对比两种编排。

## 快速开始

需要 Node.js **22.18.0 或更高版本**和 npm **10 或更高版本**。从项目根目录运行，Node.js 会直接运行本章的 TypeScript 源文件。查看帮助和运行冒烟测试可以直接执行。

```powershell
npm run study:reference -- --help
npm run study:handwriting -- --help
npm run study:reference -- --prompt "请概括入职笔记"
npm run study:reference -- --prompt "读取入职笔记" --scenario read-note
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve
npm test
```

前两条命令显示各自的 CLI 帮助，接着演示单轮文本、读取和批准写入。`npm test` 运行两套 CLI 的启动检查与参考版的各章验收。`npm run test:chapter-06` 验证 HTTP 适配器，`npm run test:chapter-07` 对比顺序与事件驱动编排。CLI 默认采用顺序编排，可加 `--orchestration events` 切换。

需要运行严格类型检查时，先根据锁文件安装开发依赖。

```powershell
npm ci
npm run typecheck
```

## 从哪里开始

从 [第 00 章环境验收](docs/00-environment.md) 确认工具链和启动状态。各章教程列出了参考版的演示和手写版的行为验收命令。

| 位置 | 用途 |
| --- | --- |
| `handlewriting/src/` | 手写练习。按章在 `cli/`、`core/`、`model/` 等模块中完成 TODO。 |
| `reference/src/` | 与练习版采用一致的源码路径和接口，用于后续对照。 |
| `fixtures/onboarding.json` | 两个入口共用的入职笔记夹具。 |
| `checks/` | CLI 启动检查、骨架验收和各章行为验收。 |


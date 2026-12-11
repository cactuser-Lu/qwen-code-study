# Qwen Code 学习版

用 TypeScript 逐章重建一个单进程 CLI Agent。课程以入职笔记为贯穿示例，从一次流式回答开始，依次加入工具回填、写入审批、取消、会话恢复、HTTP 流式适配和事件驱动编排。源码对照采用本地 Qwen Code 提交 `e24ee67af6`。[架构与路线图](Qwen-Code-学习版架构与路线图.md)

第 08–12 章把同一个 Agent 接入本地 Node.js 服务与 React Web Shell，依次加入会话管理、真实模型切换、流式 Markdown 和带审批的本地工具。

## 环境与启动

在项目根目录 `qwen-code-study/` 运行命令。需要 Node.js **22.18.0 或更高版本**和 npm **10 或更高版本**。课程验收使用本机模型夹具和 HTTP 回环服务。第 12 章在 Windows 使用系统 PowerShell，其他平台需要 `pwsh`。

```powershell
npm run study:reference -- --help
npm run study:handwriting -- --help
npm run test:starter
```

`test:starter` 用于第 00 章的初始手写骨架。它应通过，因为传入提示词会按预期触发 `TODO(01)`。第 01 章完成后改用该章的行为验收。手写目录拼写为 `handlewriting/`，CLI 脚本名是 `study:handwriting`。

安装锁定的开发依赖后，可以运行严格类型检查。

```powershell
npm ci
npm run typecheck
```

## 启动 Web Shell

```powershell
npm ci
npm run web
```

打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。可以新建、筛选、切换、重命名和删除会话。参考版会话保存在 `.web-shell/reference/`，刷新页面或重启服务后仍可查看。用 Ctrl+C 停止服务。

- **真实模型**。打开「模型设置」，填写供应方的完整 Chat Completions 地址、模型 ID 和 API Key。保存后从输入框下方选择真实模型。随时可切回「本地模拟」。网页录入的密钥仅在当前服务进程中使用。[第 10 章](docs/10-web-shell-model-settings.md)
- **流式 Markdown**。在本地模拟中发送「用 Markdown 展示学习任务」，观察标题、表格和代码块逐步出现，也可以点击「停止回复」。[第 11 章](docs/11-web-shell-react-markdown.md)
- **本地工具**。发送「读取文件 onboarding.json」或「列出工作区文件」，在网页批准一次。默认工作区为 `fixtures/`，可通过 `QWEN_STUDY_WEB_WORKSPACE` 指定练习目录。[第 12 章](docs/12-web-shell-local-tools.md)

手写版用 `npm run web:handwriting` 启动，其会话保存在 `.web-shell/handlewriting/`。

## 学习顺序与逐章自验

按 00 → 12 跟做。00–07 章构建 CLI Agent，08–09 章加入服务端和网页，10–12 章扩展模型、前端与本地工具。每章先读目标和演示，再修改 `handlewriting/` 下该章列出的文件，最后运行对应的手写验收。后续章节会在同一路径上扩展功能。

| 章节 | 完成后能观察到什么 | 参考版验收 | 手写版自验 |
| --- | --- | --- | --- |
| [00 · 启动与环境](docs/00-environment.md) | 两套 CLI 可启动，初始手写版收到提示词时触发 `TODO(01)` | `npm run study:reference -- --help` | `npm run test:starter`（仅初始骨架） |
| [01 · 单轮流式文本](docs/01-single-round-streaming.md) | 一次模型请求，两个文本增量逐块交付，完整回答进入会话（5 项） | `npm run test:chapter-01` | `npm run test:chapter-01 -- handlewriting` |
| [02 · 读取笔记与工具回填](docs/02-read-note-tool-loop.md) | `read_note` 读取一次，结果按 `callId` 进入第二次模型请求（6 项） | `npm run test:chapter-02` | `npm run test:chapter-02 -- handlewriting` |
| [03 · 写入笔记与权限审批](docs/03-update-note-approval.md) | 批准后写入一次，拒绝或无审批能力时零写入，结果带原 `callId` 回填（7 项） | `npm run test:chapter-03` | `npm run test:chapter-03 -- handlewriting` |
| [04 · 取消、调用去重与轮次预算](docs/04-cancellation-and-budget.md) | 等待审批时取消零写入，重复 ID 只执行一次，预算耗尽后停止请求（7 项） | `npm run test:chapter-04` | `npm run test:chapter-04 -- handlewriting` |
| [05 · JSONL 会话记录与重启恢复](docs/05-session-transcript.md) | 新进程恢复完整会话和工具结果，跳过未完成日志尾部，旧工具执行次数为零（6 项） | `npm run test:chapter-05` | `npm run test:chapter-05 -- handlewriting` |
| [06 · Chat Completions 流式适配](docs/06-chat-completions-stream.md) | HTTP 回环验证 SSE 分片、参数拼接、错误和取消，参数完整前零工具执行（7 项） | `npm run test:chapter-06` | `npm run test:chapter-06 -- handlewriting` |
| [07 · 单进程事件驱动编排](docs/07-event-driven-orchestration.md) | 同一场景在两种编排下的请求、审批、事件、终态和副作用一致（9 项） | `npm run test:chapter-07` | `npm run test:chapter-07 -- handlewriting` |
| [08 · Web Shell 服务端](docs/08-web-shell-server.md) | HTTP 会话管理、SSE 对话与工具回填、重启恢复、断连取消（4 项） | `npm run test:chapter-08` | `npm run test:chapter-08 -- handlewriting` |
| [09 · React Web Shell](docs/09-react-web-shell.md) | React 构建产物和流式 API 由同一服务提供，支持浏览器会话管理和对话（1 项自动检查，另含浏览器自验） | `npm run test:chapter-09` | `npm run test:chapter-09 -- handlewriting` |
| [10 · 模型配置与切换](docs/10-web-shell-model-settings.md) | 模拟与真实模型共享会话历史，密钥只在服务端发送（1 项） | `npm run test:chapter-10` | `npm run test:chapter-10 -- handlewriting` |
| [11 · React 分层与流式 Markdown](docs/11-web-shell-react-markdown.md) | 会话、对话和渲染各有模块，增量与历史共用 GFM 渲染（1 项） | `npm run test:chapter-11` | `npm run test:chapter-11 -- handlewriting` |
| [12 · 本地工具与网页审批](docs/12-web-shell-local-tools.md) | 工作区读取、PowerShell 启动、单次审批、取消与工具回填（3 项） | `npm run test:chapter-12` | `npm run test:chapter-12 -- handlewriting` |

## 整体验收

`npm test` 运行 **61 项检查**，包括两套 CLI 的 4 项启动检查和参考版 01–12 章的 57 项验收。可用下面的命令体验完整的参考版写入流程。CLI 默认使用顺序编排，加上 `--orchestration events` 切换到事件驱动编排。

```powershell
npm test
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --orchestration events
```

演示应输出「已更新笔记标题：入职准备清单」。手写版做完第 12 章后，在同一目录复跑全套 57 项验收，再检查 Node.js 和网页代码的类型。

```powershell
1..12 | ForEach-Object {
    $chapter = '{0:00}' -f $_
    npm run "test:chapter-$chapter" -- handlewriting
    if ($LASTEXITCODE -ne 0) { throw "第 $chapter 章验收失败。" }
}
npm run typecheck
npm run typecheck:web
```

`reference/src/` 存放 CLI、Agent 与 HTTP 服务端，`reference/web/` 存放 React 界面。`handlewriting/` 是动手起点。两套实现共用 `fixtures/` 中的夹具与 `checks/` 中的验收脚本。

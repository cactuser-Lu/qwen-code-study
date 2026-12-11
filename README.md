# Qwen Code 学习版

用 TypeScript 逐章重建一个单进程 CLI Agent。课程以入职笔记为贯穿示例，从一次流式回答开始，依次加入工具回填、写入审批、取消、会话恢复、HTTP 流式适配和事件驱动编排。源码对照采用本地 Qwen Code 提交 `e24ee67af6`。[架构与路线图](Qwen-Code-学习版架构与路线图.md)

第 08、09 章把同一个 Agent 接入本地 Node.js 服务与 React Web Shell，支持多会话管理、流式对话和历史恢复。

## 环境与启动

在项目根目录 `qwen-code-study/` 运行命令。需要 Node.js **22.18.0 或更高版本**和 npm **10 或更高版本**。CLI 和行为测试使用 Node.js 内置能力，模型脚本和 HTTP 回环服务都在本机运行。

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

打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。可以新建、切换、重命名和删除会话。发送「读取我的入职笔记」可以观察工具调用与逐步显示的回复，点击「停止回复」可以取消当前请求。参考版会话保存在 `.web-shell/reference/`，刷新页面或重启服务后仍可查看。用 Ctrl+C 停止服务。

默认使用本地演示模型，启动时无需 API Key。[第 08 章](docs/08-web-shell-server.md)包含兼容 Chat Completions 的服务端配置。完成两章手写后，运行 `npm run web:handwriting`，其会话保存在 `.web-shell/handlewriting/`。

## 学习顺序与逐章自验

按 00 → 09 跟做。00–07 章构建 CLI Agent，08–09 章依次加入服务端和网页。每章先读目标和演示，再修改 `handlewriting/` 下该章列出的文件，最后运行对应的手写验收。教程代码块给出当章的关键代码与新增文件。后续章节会在同一路径上扩展功能。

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

## 整体验收

`npm test` 运行 **56 项检查**，包括两套 CLI 的 4 项启动检查和参考版 01–09 章的 52 项验收。可用下面的命令体验完整的参考版写入流程。CLI 默认使用顺序编排，加上 `--orchestration events` 切换到事件驱动编排。

```powershell
npm test
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --orchestration events
```

演示应输出「已更新笔记标题：入职准备清单」。手写版做完第 09 章后，在同一目录复跑全套 52 项验收，再检查 Node.js 和网页代码的类型。

```powershell
1..9 | ForEach-Object {
    $chapter = '{0:00}' -f $_
    npm run "test:chapter-$chapter" -- handlewriting
    if ($LASTEXITCODE -ne 0) { throw "第 $chapter 章验收失败。" }
}
npm run typecheck
npm run typecheck:web
```

`reference/src/` 存放 CLI、Agent 与 HTTP 服务端，`reference/web/` 存放 React 界面。`handlewriting/` 是动手起点。两套实现共用 `fixtures/` 中的夹具与 `checks/` 中的验收脚本。

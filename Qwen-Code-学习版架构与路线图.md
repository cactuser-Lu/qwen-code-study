# Qwen Code 学习版架构与路线图

建议把学习版做成一个**可离线复现的单工作区 CLI Agent**。课程用同一份入职笔记贯穿始终。先让模型读取并概括笔记，跑通「模型请求工具 → 本地执行 → 结果回填 → 模型继续」；再让模型修改笔记标题，用审批、取消和重启后的追问观察权限与会话边界。

沿这条主线，可以看到 CLI 如何驱动运行时，运行时如何组织模型和工具的多轮交互，以及会话如何保存可供下一次请求使用的状态。

## 1. 调研基准与主线选择

- **本地仓库**位于 `C:\project\08\qwen-code`。
- **源码基准**为 `e24ee67af6142500e12f0e2dc1cbedf28401ce8e`，分支 `fix/daemon-detached-background-liveness`。`0.29.1` 是该提交的包清单版本。
- **课程主线**采用 `packages/cli` → `packages/core` 的本地直接执行，选择无头、纯文本输出、单会话模式。官方文档把直接执行与经 ACP 的执行分开。直接 CLI 已包含完整的模型及工具循环，适合作为单进程课程。[Qwen Code 官方架构概览](https://qwenlm.github.io/qwen-code-docs/zh/developers/architecture/)

| 本地执行入口 | 如何定位 | 与本课程的关系 |
| --- | --- | --- |
| 直接 CLI | 根 `package.json` 的 `qwen` bin 进入 `scripts/cli-entry.js`。`esbuild.config.js:210` 的 CLI 打包入口是 `packages/cli/src/cli.ts`，包清单依赖 `@qwen-code/qwen-code-core`。 | 主线。 |
| Harness CLI | `packages/qwen/src/main.ts` 调用 `@qwen-code/cli`，其清单将其解析到 `packages/harness/cli`。`packages/qwen/README.md` 明确说明两套 CLI 都声明了 `qwen` 二进制名。 | 独立实现。若改学这条路径，需要重新确认入口、运行开关和测试。 |
| ACP 与 daemon | `qwen serve` 使用 ACP bridge 驱动 ACP 进程，并暴露 HTTP 和 SSE。 | 适合在完成 Agent 主线后学习远程宿主与工作区路由。 |

**版本之外还要固定运行模式。** 工作树中，无头模式默认启用共享 Agent Loop 和内部事件总线，环境覆盖优先于设置，设置再覆盖宿主默认值。所以 HEAD 下还可选择共享顺序实现及旧实现。学习版先用顺序循环讲清三个路径共有的控制流，再把默认的事件编排做成进阶章节。源码见 `packages/core/src/config/agent-loop-rollout.ts:40、133`，三路对照见 `integration-tests/cli/agent-loop-parity.test.ts:405、428`。

## 2. 上游一次用户请求怎样完成

下表中的路径以本地源码基准为准。列出符号和行号是为了方便在编辑器里按顺序下断点。

| 阶段 | 源码入口 | 学习时要观察什么 |
| --- | --- | --- |
| 接收请求 | `packages/cli/src/cli.ts:727` → 同目录 `llm.tsx:1801` → `nonInteractiveCli.ts:2890` 调用 `runAgentLoop` | CLI 把输入交给运行时，提供输出、权限交互能力和取消信号。 |
| 构造模型轮 | `packages/core/src/core/agent-loop.ts:314、421` → 同目录 `client.ts:4057` 的 `LlmClient.sendMessageStream` → `turn.ts:839` 的 `Turn.run` → `llm-chat.ts:3679` | 系统提示、上下文和工具声明进入模型请求。供应方响应经转换成为宿主可消费的文本、工具和终止事件。 |
| 调度下一步 | `packages/core/src/event-bus/adapter.ts:34` → 同目录 `conversation.ts:59、97、125`、`llm.ts:53`、`tool.ts:55` | 默认总线以事件推进一次运行，仍复用 `runModelRound` 和 `runToolBatch`。内部调度事件、CLI 展示事件和 daemon 对外 SSE 各有边界。 |
| 执行并回填工具 | `packages/core/src/core/agent-loop.ts:536、845` → 同目录 `coreToolScheduler.ts:3241、4140`。声明和查找见 `packages/core/src/tools/tool-registry.ts:1041、1530`。 | 模型轮产生的调用经参数及权限检查。工具结果按调用身份配对并进入下一模型轮，用户原消息留在上下文中。 |
| 记录与恢复 | `packages/core/src/services/chatRecordingService.ts:3790、4252、4419`、同目录 `sessionService.ts:3914`、`session-api-history.ts:604` | 用户消息、助手消息和工具结果形成结构化记录，恢复服务将记录投影回模型所需的历史。 |

### 轮次的两个边界

1. **模型轮结束与用户轮结束是两个状态。** 模型轮可以在流结束时留下工具调用，Agent 还要执行工具并再发一轮。如果同轮收到取消等终止事件，终止优先。见 `packages/core/src/event-bus/loop.test.ts:215、421、483`。
2. **上游的 `maxRounds` 可以是宿主的分步驱动参数。** 无头宿主可以向共享 loop 每次传 `maxRounds: 1`，收到 `next_round` 后把结果回送并继续。学习版的 `maxModelRounds` 则直接限制整次用户请求的模型轮数。见 `packages/cli/src/nonInteractiveCli.ts:3271、3322` 与 `packages/core/src/core/agent-loop.ts:351`。

## 3. 简化版架构

建议使用 Node.js 22 和 TypeScript，先在一个包里划分模块。保留静态类型和异步事件这两项能直接帮助阅读上游的技术选择。

```mermaid
flowchart TD
    Host["CLI / Host"] -->|"用户输入、取消信号"| Core["AgentLoop"]
    Core -->|"历史、工具声明"| Model["ModelPort"]
    Model -->|"文本和工具调用"| Core
    Core --> Runner["ToolRunner"]
    Runner -->|"查找和校验"| Registry["ToolRegistry"]
    Runner -->|"权限决策"| Policy["Policy"]
    Policy -->|"需要审批"| Host
    Runner -->|"获准后执行"| Work["NoteWorkspace"]
    Runner -->|"含 callId 的结果"| Core
    Core --> History["Session / TranscriptStore"]
    Core -->|"课程事件"| Host
```

| 模块 | 契约与取舍 |
| --- | --- |
| **CLI / Host** | 处理命令行输入、文本展示、审批询问与 Ctrl+C。把配置和能力通过接口交给 Core，测试宿主可以注入审批决定。 |
| **AgentLoop** | 负责模型轮、工具批次和下一轮的编排。用户轮的终止结果可区分完成、取消、错误和预算耗尽。初版按序执行，用统一的异步事件向宿主报告进度。 |
| **ModelPort** | `stream(messages, toolSchemas, signal)` 输出模型帧。用 `ScriptedModel` 逐轮声明响应，同时检查实际收到的历史与工具声明。一个 OpenAI-compatible 适配器可在进阶课中加入。 |
| **工具与权限** | `read_note` 读取笔记，`update_note` 修改标题。先查找并校验，再判定 allow / ask / deny，最后执行。权限结果和调用结果保留 `callId`，便于下一轮匹配。 |
| **会话与工作区** | 模型历史保存用户、助手工具调用及结构化工具结果。会话日志记录完整用户轮，恢复时还原模型上下文。虚拟笔记属于独立的工作区，其内容可以从夹具或独立快照加载。 |

**保留三条可观察约束。** 工具结果确实被下一次模型请求收到；审批或取消发生在副作用门槛之前；重启只恢复已提交的上下文，旧工具执行次数不增加。单进程串行调度、虚拟工作区、线性 JSONL 和完整轮恢复是教学取舍。生产级沙箱、真实 Shell、多宿主、MCP、扩展与多 Agent 适合作为独立选题。

## 4. 项目结构与练习起点

```text
qwen-code-study/
├── README.md
├── docs/                         # 00–05 主线，06–12 进阶
├── fixtures/                     # 笔记、脚本模型场景、预期行为
├── checks/                       # 按章节选择的共享验收
├── reference/                    # 完整的参考实现
│   ├── package.json
│   ├── tsconfig.json
│   ├── web/                      # 09 章的 React 界面
│   └── src/
│       ├── cli/                  # 入口、输出、审批和取消
│       ├── core/
│       │   ├── protocol.ts       # 消息、工具调用和事件类型
│       │   ├── agent-loop.ts
│       │   └── session.ts
│       ├── model/                # ModelPort、ScriptedModel、进阶适配器
│       ├── tools/                # 注册、验证、执行与两个笔记工具
│       ├── permissions/
│       │   └── policy.ts
│       ├── storage/              # NoteWorkspace、TranscriptStore
│       └── server/               # 08 章的 HTTP、会话与 SSE
└── handlewriting/                # 保持相同的配置、接口和 src/ 路径
```

骨架预填构建配置、CLI 壳、协议类型、夹具加载和验收驱动。把模型回填、工具注册与调度、审批门槛、终止状态和恢复投影留成按章编号的 TODO。每处 TODO 指向章节、待实现的行为和验收场景。通过同一测试驱动选择两份实现，并核验模块解析到了指定目录。

## 5. 按依赖渐进式添加功能

贯穿场景的初始笔记是 `onboarding`。相邻章节复用同一条笔记和同一组接口。表中的检查是未来学习版需要实现的验收契约。

| 章 | 在上一章之上做什么 | 最小验收 |
| --- | --- | --- |
| **00 · 启动与协议** | 搭建 CLI 壳、模型端口、消息与事件类型。配置一个固定会话和虚拟工作区。 | 两份实现都能启动。对骨架执行第一个核心用例时，明确命中对应 TODO。 |
| **01 · 单轮流式文本** | 用 `ScriptedModel` 通过异步事件产出两个文本增量和模型轮结束。CLI 渲染；Core 记录当轮用户与助手消息。 | 假模型收到用户消息；共一次请求、两个文本增量、一次用户轮结束。 |
| **02 · 从读取到模型回填** | 实现 `read_note` 声明、查找、校验和串行执行。第一轮发出 `callId=r1`，将调用与结果写入历史并启动第二模型轮。**这是第一个完整 Agent 里程碑。** | 第二次请求同时包含助手调用和同 ID 的工具结果，读取只执行一次。替换笔记文本后，第二轮收到新值。后续追问也能看到这段历史。 |
| **03 · 写入与审批** | 加入 `update_note`，默认 ask。引入可注入的审批宿主，以及无审批能力时的明确拒绝。工具注册和自动批准保留为两个独立判断。 | 批准后写入一次；拒绝、无法询问和坏参数都零写入。等待期间不变更工作区，规则冲突时 deny 优先。 |
| **04 · 取消、错误与预算** | 共享取消信号，补充非法调用、模型错误、调用去重和轮数预算。区分审批前取消与工具已经开始的场景。 | 同轮已终止的调用不会执行；批准前取消零写入；同一受理 ID 不重复执行；预算耗尽时没有第 N+1 次请求。 |
| **05 · 会话与重启恢复** | 追加结构化 JSONL，以用户轮结束标记提交边界。新进程按会话 ID 加载最近完整轮并投影为模型历史。**到这里主线完整。** | 进程 B 的追问请求包含进程 A 的结构化回填结果，旧调用未重跑。给日志附加一段未完成的尾部，仍可恢复到上一次完整轮。 |
| **06 · 进阶：模型协议适配** | 增加一个 OpenAI-compatible Chat Completions 流适配器。使用回环服务控制分片、工具参数组装、错误和取消。 | 同一模型帧契约可由脚本模型与回环协议实现分别满足。未收到完整参数前，工具无执行。 |
| **07 · 进阶：事件驱动编排** | 保持模型轮和工具批次的接口，增加单进程事件状态机，用运行 ID 隔离事件并处理结束清理。 | 用同一组场景对比顺序版与事件版的模型请求、审批结果、终止原因和副作用计数。 |
| **08 · 进阶：Web Shell 服务端** | 在 07 章的 Agent 上增加 Node.js HTTP 宿主，用会话索引管理多份 JSONL，用 SSE 发送 Agent 事件。 | 回环验证会话增删改查、工具回填、重启恢复、同会话冲突和断连取消。 |
| **09 · 进阶：React Web Shell** | 用 React 接入会话 API 和对话流，通过同一 Node.js 服务提供 Vite 构建产物。 | 构建后读取首页及静态资源。在浏览器验证发送、停止、切换会话和刷新恢复。 |
| **10 · 进阶：模型配置与切换** | 给服务端加模型目录，客户端在同一会话内选择本地模拟或兼容 Chat Completions 供应方。 | 回环供应方收到真实分支的模型 ID、密钥和历史，模拟分支不请求供应方。 |
| **11 · 进阶：React 分层与流式 Markdown** | 拆分会话状态、对话状态、输入与消息渲染，助手的 SSE 增量与历史共用 GFM 组件。 | 对比未收齐时和最终的渲染，在浏览器验证会话操作和停止回复。 |
| **12 · 进阶：本地工具与网页审批** | 文件读取和固定 PowerShell 操作使用工作区，Agent 等待网页的一次性审批，再回填结果。 | 检查实际 PowerShell 输出、拒绝、断连、越界路径和单次令牌。 |

08、09 章先用 `read_note` 建立浏览器宿主。10–12 章继续扩展模型配置、前端结构和工作区工具。学习版服务监听本机，CLI 仍提供第 03 章的写入审批流程。[第 08 章教程](docs/08-web-shell-server.md) · [第 10 章教程](docs/10-web-shell-model-settings.md) · [第 12 章教程](docs/12-web-shell-local-tools.md)

### 验收时观察哪一层

- **Agent 控制流**用进程内脚本模型，检查实际传入的消息、`callId`、请求时序和工具执行次数。上游 `packages/core/src/core/agent-loop.test.ts:95、221` 已用类似方式验证下一轮回填。
- **供应方协议**在 06 章用本地回环服务检查分片和错误。上游的 `integration-tests/fake-openai-server.ts` 与同目录测试提供了现成参照。真实模型可以单独联调，课程验收全程使用确定性夹具。
- **持久化与副作用**用跨进程测试验证。模型历史恢复、笔记状态持久化、工具执行次数是三个独立观察点。审批行为参见 [Qwen Code 无头模式](https://qwenlm.github.io/qwen-code-docs/zh/users/features/headless/)和[审批模式](https://qwenlm.github.io/qwen-code-docs/zh/users/features/approval-mode/)。

## 6. 用本案例反查 Skill

现有 Skill 能引导生成者固定源码版本、追踪典型路径、设计同构骨架并按章验收。Qwen Code 暴露了四处需要更具体判断的地方。

| 缺口 | 这次实际遇到的问题 | 建议加入 [Skill](../skills/rebuild-system-for-learning/SKILL.md) 的规则 |
| --- | --- | --- |
| **设计调研缺少结束条件** | Skill 默认生成参考实现、骨架并逐章复跑。本次只需要可评审的架构和课程设计。 | 在入口判断交付层级。设计任务交付证据、架构、范围、目录、练习点和分章验收；明确实查证据和拟议检查，完成设计桌面走查即可。 |
| **固定提交不足以锁定实际入口** | 同一提交中两个 CLI 声明同名二进制，主 CLI 内的开关还会改变运行分支。 | 将包或二进制、运行模式及影响分支的开关与 commit 一并记录。用打包配置、实际导入和对应测试核实路径。 |
| **最短闭环可能避开系统核心** | 纯文本流可以顺利运行，却完全不碰模型与工具的闭环。 | 为最早里程碑指定一个能证明核心机制的场景，并加一条可区分错误实现的反例。这里应断言第二次模型请求含对应结果，同时用拒绝或取消证明执行次数为零。 |
| **外部依赖、权限与恢复需要明确验收** | 最终文本可以碰巧相同。它无法证明参数分片正确组装、审批前没有写入，或恢复后没有重跑工具。 | 对非确定性外部依赖分别验证控制流与协议适配。对副作用系统明确状态所有者、权限门槛和提交边界，并断言事件顺序、实际状态和执行次数。 |

### 本次验证范围

已核对固定提交下的安装入口、运行开关、关键符号与对应测试。通过 Vitest 的程序化入口加载上游测试配置所用的 setup，把缓存指向临时目录，抽跑 `agent-loop`、`event-bus/loop` 和 `agent-loop-rollout` 三组测试，**105 项中 104 项通过**。失败项是 `packages/core/src/core/agent-loop.test.ts:1088` 的 `exec` 脚本调度用例，预期 `success`，实际返回 `error`，原因未定位。学习版的目录、接口与分章验收是本报告的设计方案。

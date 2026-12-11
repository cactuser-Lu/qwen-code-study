# React 仓库实例

本 Skill 来自对 ReactSouceCodeStudy 的源码布局、教程和演示的考察。以下路径均是原 React 仓库内的相对路径，用于解释设计来源。

| 原仓库材料 | 可借鉴的方法 |
| --- | --- |
| `react-debugger/vite.config.js` 和 `doc/react-debugger/1、React 源码调试环境搭建.md` | README 标注以 React 18.2.0 为调试基准，Vite 将入口解析到本地源码。课文可以从真实入口追到对应文件和函数。是否单独提供上游调试工程取决于学习需要。 |
| `weak-react/packages/{react,react-reconciler,react-dom,shared}` | 保留输入描述、协调器、宿主操作和共享类型的职责边界。其他系统可以通过少量源码文件表达同样清楚的边界。 |
| `doc/weak-react/` 第 2 至 7 章 | 用 JSX 元素、Fiber、更新队列、Render、Commit 和 DOM 挂载串起首个可见闭环。第 6 章先做 Mutation，说明它在真实 Commit 流程中的位置。 |
| `doc/weak-react/` 第 8 至 16 章，`weak-react/demos/test-1/demo/TaskListDemo.tsx` | 再进入状态、事件、Diff、调度和副作用。任务列表重排使依赖 `key` 的身份保持容易观察。 |
| `weak-react/packages/react-noop-renderer/` 和 `doc/weak-react/16、实现 Noop Renderer.md` | 用内存宿主隔离真实 DOM，验证更新结果和副作用相关行为，展示如何保留核心机制并简化运行环境。 |
| `react-debugger-handwriting/vite.config.js` 与 `react-debugger-handwriting/src/main.jsx` | 独立配置和示例入口直接加载练习源码，适合设断点。现有目录已经有基础挂载代码和后续 TODO，属于个人练习进度。新生成的 `handlewriting/` 从教程规定的起始状态交付。 |

迁移这个模式时，先找目标系统里相当于首次挂载的最小输出，再找相当于任务重排的变化场景。第一次建立输入、核心模块和输出之间的联系，第二次用同一个示例验证内部状态或顺序约束。React 的具体章节、命名和工具链只适用于这一案例。

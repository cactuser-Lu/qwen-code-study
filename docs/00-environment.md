# 第 00 章 · 启动与环境

本章的目标是跑通两套 CLI 的启动入口，并验证真正提交提示词时会到达 Agent 循环的练习起点。

## 确认工具链

在项目根目录运行以下命令。最低要求为 Node.js `22.18.0` 和 npm `10`。Node.js 原生类型擦除负责启动 TypeScript，内置测试运行器负责冒烟测试。TypeScript 编译器作为本地开发依赖提供静态检查。

```powershell
node --version
npm --version
```

## 验收启动与练习入口

1. 运行两套 CLI 的帮助入口。两条命令均应成功退出并显示用法。

   ```powershell
   npm run study:reference -- --help
   npm run study:handwriting -- --help
   ```

2. 向初始手写骨架提交提示词。应提示 `TODO(01)` 并以非零状态退出，表示请求已经进入手写版的 Agent 循环。参考版可以运行 [第 01 章演示](01-single-round-streaming.md)。

   ```powershell
   npm run study:handwriting -- --prompt "请概括入职笔记"
   ```

3. 运行共享测试，两条命令均应成功退出。`npm test` 检查两版帮助和参数错误，并运行参考版章节验收。`npm run test:starter` 检查初始手写骨架的提示词请求会命中 `TODO(01)`。写完第 01 章后，用 `npm run test:chapter-01 -- handlewriting` 验收练习结果。

   ```powershell
   npm test
   npm run test:starter
   ```

以上验收直接使用 Node.js，可以在安装开发依赖之前执行。需要编辑器和命令行的静态类型检查时，安装锁定的开发依赖并运行检查。

```powershell
npm ci
npm run typecheck
```

## 下一章

跟做 [第 01 章单轮流式文本](01-single-round-streaming.md)，用脚本模型把一次用户输入转成可观察的文本增量，继续沿用 `fixtures/onboarding.json`。

import { execFile } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Tool } from "./tool-registry.ts";

const run = promisify(execFile);
const maxBytes = 32_768;
const textFile = /\.(md|txt|json|jsonl|csv|ya?ml|ts|tsx|js|mjs|jsx|css|html)$/i;
export const operations = {
  "Get-ChildItem -Name": "Get-ChildItem -LiteralPath . -Name",
  "Get-Location": "(Get-Location).Path",
  "Get-Date": "Get-Date -Format o",
} as const;

function readPath(input: unknown) {
  const path = readField(input, "path");
  if (typeof path !== "string" || path.length > 240 ||
    /[:*?"<>|\u0000-\u001f]/.test(path) ||
    path.split(/[\\/]/).some((part) => !part || part.startsWith(".") || /[. ]$/.test(part)) ||
    !textFile.test(path)) {
    throw new Error("请输入工作区内可读文本的相对路径，例如 onboarding.json。");
  }
  return path;
}

function readField(value: unknown, name: string): unknown {
  return value !== null && typeof value === "object" ? Reflect.get(value, name) : undefined;
}

function command(input: unknown): keyof typeof operations {
  const value = readField(input, "command");
  if (typeof value !== "string" || !Object.hasOwn(operations, value)) {
    throw new Error("请选择 Get-ChildItem -Name、Get-Location 或 Get-Date。");
  }
  return value as keyof typeof operations;
}

export function createLocalTools(rootPath: string): Tool[] {
  return [
    {
      schema: {
        name: "read_file",
        description: "读取工作区内的 UTF-8 文本，例如 onboarding.json。需要用户批准。",
        inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
      },
      validate: readPath,
      async execute(input, signal) {
        const path = readPath(input);
        const root = await realpath(rootPath);
        const target = await realpath(resolve(root, path));
        const inside = relative(root, target);
        if (isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`)) {
          throw new Error("文件必须位于工作区内。");
        }
        readPath({ path: inside });
        if (!(await stat(target)).isFile()) throw new Error("只支持普通文本文件。");
        signal.throwIfAborted();
        const file = await open(target, "r");
        try {
          if (!(await file.stat()).isFile()) throw new Error("只支持普通文本文件。");
          const buffer = Buffer.alloc(maxBytes + 1);
          let used = 0;
          while (used < buffer.length) {
            signal.throwIfAborted();
            const { bytesRead } = await file.read(buffer, used, buffer.length - used, null);
            if (!bytesRead) break;
            used += bytesRead;
          }
          if (used > maxBytes) throw new Error("文件超过 32 KiB。");
          if (buffer.subarray(0, used).includes(0)) throw new Error("文件不是 UTF-8 文本。");
          return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
        } finally {
          await file.close();
        }
      },
    },
    {
      schema: {
        name: "run_command",
        description: "用本机 PowerShell 查看工作区列表、当前目录或时间。需要用户批准。",
        inputSchema: {
          type: "object", properties: { command: { type: "string", enum: Object.keys(operations) } },
          required: ["command"], additionalProperties: false,
        },
      },
      validate: command,
      async execute(input, signal) {
        const fixedScript = operations[command(input)];
        const cwd = await realpath(rootPath);
        const executable = process.platform === "win32"
          ? join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
          : "pwsh";
        const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'; ${fixedScript}`;
        const systemRoot = process.env.SystemRoot;
        signal.throwIfAborted();
        const { stdout } = await run(executable, [
          "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
        ], {
          cwd, signal, maxBuffer: maxBytes, timeout: 5000, windowsHide: true,
          env: { PATH: process.env.PATH, ...(systemRoot ? { SystemRoot: systemRoot } : {}) },
        });
        return stdout.trim() || "命令完成，未返回输出。";
      },
    },
  ];
}

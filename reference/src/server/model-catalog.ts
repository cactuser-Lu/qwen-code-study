import { createChatCompletionsModel } from "../model/chat-completions.ts";
import type { ModelPort } from "../model/model-port.ts";
import { createWebDemoModel } from "../model/web-demo-model.ts";
import { HttpError } from "./http.ts";
import type { ModelSettings } from "./web-protocol.ts";

export interface ProviderSeed {
  readonly endpoint: string;
  readonly models: readonly string[];
  readonly apiKey?: string;
}

function validate(seed: ProviderSeed) {
  let endpoint: URL;
  try {
    endpoint = new URL(seed.endpoint);
  } catch {
    throw new HttpError(400, "请填写完整的 Chat Completions URL。");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if ((endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && loopback)) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new HttpError(400, "接口需要 HTTPS 或本机 HTTP 地址，URL 中不能写凭据、查询参数或片段。");
  }
  const models = [...new Set(seed.models.map((name) => name.trim()))];
  if (models.length < 1 || models.length > 12 || models.some((name) => !/^[\w][\w./:@-]{0,127}$/.test(name))) {
    throw new HttpError(400, "请输入 1 至 12 个有效的模型 ID。");
  }
  if (seed.apiKey && !/^[\x21-\x7E]{1,2048}$/.test(seed.apiKey)) {
    throw new HttpError(400, "API Key 格式无效。");
  }
  return { endpoint, models, apiKey: seed.apiKey };
}

const remoteId = (name: string) => `chat:${name}`;

export function createModelCatalog(seed?: ProviderSeed, demo: () => ModelPort = createWebDemoModel) {
  let provider = seed ? validate(seed) : undefined;
  const startModel = provider ? remoteId(provider.models[0]) : "demo";
  return {
    settings(): ModelSettings {
      return {
        defaultModelId: provider?.models.some((name) => remoteId(name) === startModel) ? startModel : "demo",
        options: [
          { id: "demo", label: "本地模拟", source: "demo" },
          ...(provider?.models ?? []).map((name) => ({ id: remoteId(name), label: name, source: "provider" as const })),
        ],
        provider: provider ? {
          endpoint: provider.endpoint.href, modelNames: provider.models, hasKey: Boolean(provider.apiKey),
        } : undefined,
      };
    },
    configure(input: Record<string, unknown>) {
      const { endpoint, models, apiKey, clearKey } = input;
      if (typeof endpoint !== "string" || endpoint.length > 2048 || !Array.isArray(models) ||
        models.length > 12 || !models.every((name) => typeof name === "string") ||
        (apiKey !== undefined && (typeof apiKey !== "string" || !apiKey.trim())) ||
        (clearKey !== undefined && typeof clearKey !== "boolean")) {
        throw new HttpError(400, "模型配置格式无效。");
      }
      const next = validate({ endpoint, models, apiKey: typeof apiKey === "string" ? apiKey.trim() : undefined });
      const preserved = !clearKey && provider?.endpoint.origin === next.endpoint.origin ? provider?.apiKey : undefined;
      if (!clearKey && !next.apiKey && provider?.apiKey && !preserved) {
        throw new HttpError(400, "更换接口域名时，请重新填写 API Key 或勾选清除。");
      }
      provider = { ...next, apiKey: clearKey ? undefined : next.apiKey ?? preserved };
    },
    remove() { provider = undefined; },
    select(id: string) {
      if (id === "demo") return demo();
      const model = provider?.models.find((name) => remoteId(name) === id);
      if (!provider || !model) throw new HttpError(400, "所选模型不可用，请重新选择。");
      return createChatCompletionsModel({ endpoint: provider.endpoint, model, apiKey: provider.apiKey });
    },
  };
}

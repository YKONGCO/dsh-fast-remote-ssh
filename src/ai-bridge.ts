import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AI_BRIDGE_PORT } from "./bridge-constants.js";

const MAX_BODY_BYTES = 64 * 1024;

/**
 * Loopback OpenAI-compatible chat/completions endpoint backed by the DSH LLM
 * service. The Rust approval gate already speaks the OpenAI protocol in its
 * "custom" mode, so pointing it at this address lets it reuse the model and
 * credentials configured in DeepSeek Harness without any backend change.
 *
 * The request's model and api_key are intentionally ignored: the bridge always
 * uses the default model selected in Harness. It listens only on 127.0.0.1.
 */

interface OpenAiTextPart {
  type: string;
  text?: string;
}

interface OpenAiMessage {
  role: string;
  content: string | OpenAiTextPart[] | null;
}

interface ChatRequest {
  model?: string;
  messages: OpenAiMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  [key: string]: unknown;
}

interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function sendOpenAiError(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, {
    error: { message, type: "invalid_request_error", code: null },
  });
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, "请求体过大"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function parseRequest(value: unknown): ChatRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "请求体必须是 JSON 对象");
  }
  const body = value as Record<string, unknown>;
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new HttpError(400, "messages 必须是非空数组");
  }
  const messages: OpenAiMessage[] = [];
  for (const raw of body.messages) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new HttpError(400, "每条消息必须是对象");
    }
    const message = raw as Record<string, unknown>;
    if (typeof message.role !== "string") {
      throw new HttpError(400, "消息缺少 role");
    }
    let content: string | OpenAiTextPart[] | null;
    if (typeof message.content === "string" || message.content === null) {
      content = message.content;
    } else if (Array.isArray(message.content)) {
      content = message.content.map((part) => {
        if (!part || typeof part !== "object" || Array.isArray(part)) {
          throw new HttpError(400, "消息 content 分片无效");
        }
        const record = part as Record<string, unknown>;
        if (typeof record.type !== "string") {
          throw new HttpError(400, "消息 content 分片缺少 type");
        }
        return {
          type: record.type,
          ...(typeof record.text === "string" ? { text: record.text } : {}),
        };
      });
    } else {
      throw new HttpError(400, "消息 content 类型无效");
    }
    messages.push({ role: message.role, content });
  }
  const temperature =
    typeof body.temperature === "number" && Number.isFinite(body.temperature)
      ? Math.min(2, Math.max(0, body.temperature))
      : 0;
  const maxTokens =
    typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
      ? Math.min(320000, Math.max(1, Math.floor(body.max_tokens)))
      : 512;
  return { ...body, messages, temperature, max_tokens: maxTokens, stream: body.stream === true };
}

/** Convert OpenAI messages to the DSH LLM message shape. */
function toDshMessages(messages: OpenAiMessage[]): Array<{ role: string; content: Array<{ type: string; text: string }> }> {
  return messages.map((message) => {
    let text = "";
    if (typeof message.content === "string") {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      text = message.content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text ?? "")
        .join("");
    }
    return { role: message.role, content: [{ type: "text", text }] };
  });
}

export class AiBridgeServer {
  private server: Server | null = null;

  constructor(private readonly ctx: any) {}

  async start(): Promise<{ url: string }> {
    if (this.server) {
      return { url: `http://127.0.0.1:${AI_BRIDGE_PORT}/v1` };
    }
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!response.headersSent) sendOpenAiError(response, 500, message);
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(AI_BRIDGE_PORT, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
    return { url: `http://127.0.0.1:${AI_BRIDGE_PORT}/v1` };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  private service(name: string): any {
    try {
      if (typeof this.ctx?.get === "function") return this.ctx.get(name);
    } catch {
      /* fall through to the injected property */
    }
    return this.ctx?.[name];
  }

  private llm(): any {
    const llm = this.service("llm");
    if (!llm || typeof llm.stream !== "function") {
      throw new Error("DSH 模型服务不可用，请确认 Harness 已加载模型插件");
    }
    return llm;
  }

  private async resolveSelection(): Promise<ModelSelection> {
    const defaultModel = this.service("agentDefaultModel");
    const current = defaultModel?.currentSelection?.();
    if (typeof current?.provider === "string" && typeof current?.model === "string") {
      return {
        provider: current.provider,
        model: current.model,
        ...(typeof current.reasoningEffort === "string"
          ? { reasoningEffort: current.reasoningEffort }
          : {}),
      };
    }
    const llm = this.llm();
    const providers = typeof llm.listProviders === "function" ? llm.listProviders() : [];
    for (const provider of Array.isArray(providers) ? providers : []) {
      if (typeof provider?.id !== "string") continue;
      const models =
        typeof llm.listModels === "function" ? await llm.listModels(provider.id) : [];
      const model = (Array.isArray(models) ? models : []).find(
        (entry: any) =>
          typeof entry?.id === "string" &&
          (!Array.isArray(entry.inputModalities) || entry.inputModalities.includes("text")),
      );
      if (model) return { provider: provider.id, model: model.id };
    }
    throw new Error("DSH 默认模型不可用，请先在 Harness 中选择模型");
  }

  private callModel(
    selection: ModelSelection,
    request: ChatRequest,
  ): AsyncIterable<{ text: string; done: boolean }> {
    const llm = this.llm();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 300_000);
    // 审批是短分类任务，关闭思考：DSH 里 reasoningEffort "off" 就是 OpenAI
    // 的 thinking:{type:"disabled"}，让模型直接给出决策 JSON，不再裹思考文本。
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: "off",
      messages: toDshMessages(request.messages),
      temperature: request.temperature,
      maxTokens: request.max_tokens,
      signal: controller.signal,
    });
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        let iterator: AsyncIterator<any> | null = null;
        return {
          async next() {
            try {
              if (!iterator) iterator = (stream as AsyncIterable<any>)[Symbol.asyncIterator]();
              while (true) {
                const result = await iterator.next();
                if (result.done) {
                  clearTimeout(timer);
                  return { value: { text: "", done: true }, done: true };
                }
                const chunk = result.value;
                if (chunk?.type === "text-delta" && typeof chunk.text === "string") {
                  return { value: { text: chunk.text, done: false }, done: false };
                }
                if (chunk?.type === "block-end" && chunk.block?.type === "text") {
                  const text = self.extractBlockText(chunk.block.text);
                  if (text) return { value: { text, done: false }, done: false };
                }
                if (chunk?.type === "finish") {
                  const reason = chunk.reason;
                  if (reason?.kind === "error" || reason?.kind === "aborted") {
                    const failure = reason.failure;
                    throw new Error(
                      `DSH 模型调用失败：${failure?.code ?? reason.kind} ${failure?.message ?? ""}`.trim(),
                    );
                  }
                  clearTimeout(timer);
                  return { value: { text: "", done: true }, done: true };
                }
              }
            } catch (error) {
              clearTimeout(timer);
              if (controller.signal.aborted) throw new Error("DSH 模型调用超时");
              throw error;
            }
          },
          async return() {
            clearTimeout(timer);
            if (iterator && typeof iterator.return === "function") await iterator.return();
            return { value: { text: "", done: true }, done: true };
          },
        };
      },
    };
  }

  private extractBlockText(value: unknown): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return value
        .filter((part) => part && typeof part === "object" && (part as any).type === "text")
        .map((part) => String((part as any).text ?? ""))
        .join("");
    }
    return "";
  }

  /** Keep only the first balanced JSON object, dropping fences, thinking tags and trailing text. */
  private firstJsonObject(content: string): string | null {
    const text = content
      .replace(/<think[\s\S]*?<\/think>/gi, "")
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    const start = text.indexOf("{");
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  private parseJsonObject(content: string): string | null {
    const candidate = this.firstJsonObject(content);
    if (!candidate) return null;
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      return null;
    }
  }

  /**
   * Non-stream completion used by the approval gate. DeepSeek JSON Mode guidance:
   * the prompt already contains the "JSON" keyword and an example object (the
   * backend SYSTEM_PROMPT does), so the model is steered to emit JSON only.
   * DSH's provider-neutral llm.stream has no response_format option, so the
   * bridge enforces the contract instead: extract the first balanced object,
   * retry once with a larger token budget if the reply was blank/truncated, and
   * fail with a clear error instead of handing garbage to the backend.
   */
  private async completeJson(
    selection: ModelSelection,
    request: ChatRequest,
  ): Promise<string> {
    let attempt = 0;
    let content = "";
    let maxTokens = request.max_tokens ?? 512;
    while (attempt < 2) {
      const messages =
        attempt === 0
          ? request.messages
          : [
              ...request.messages,
              {
                role: "user" as const,
                content:
                  'Your previous reply was not a single valid JSON object. Reply with only that JSON object, for example {"decision":"approve","reason":"..."}, with no markdown fences or extra text.',
              },
            ];
      content = "";
      for await (const piece of this.callModel(selection, {
        ...request,
        messages,
        max_tokens: maxTokens,
      })) {
        content += piece.text;
      }
      const candidate = this.parseJsonObject(content);
      if (candidate) return candidate;
      attempt++;
      maxTokens = Math.min(4096, Math.max(maxTokens * 2, 1024));
    }
    throw new Error(
      content.trim().length === 0
        ? "模型返回了空内容（JSON 输出可能被丢弃），请重试"
        : "模型未返回有效的 JSON 对象",
    );
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const path = request.url?.split("?")[0] ?? "";
      if (path === "/v1/models" && request.method === "GET") {
        const selection = await this.resolveSelection();
        sendJson(response, 200, {
          object: "list",
          data: [
            {
              id: `${selection.provider}/${selection.model}`,
              object: "model",
              created: Math.floor(Date.now() / 1000),
              owned_by: selection.provider,
            },
          ],
        });
        return;
      }
      if (
        (path !== "/v1/chat/completions" && path !== "/chat/completions") ||
        request.method !== "POST"
      ) {
        throw new HttpError(404, "not found");
      }

      const raw = await readBody(request);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "请求体不是有效的 JSON");
      }
      const chatRequest = parseRequest(parsed);
      const selection = await this.resolveSelection();
      const modelId = `${selection.provider}/${selection.model}`;
      const created = Math.floor(Date.now() / 1000);
      const completionId = `chatcmpl-${randomBytes(10).toString("hex")}`;

      if (chatRequest.stream) {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive",
        });
        const send = (payload: unknown) => response.write(`data: ${JSON.stringify(payload)}\n\n`);
        send({
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: modelId,
          choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
        });
        for await (const piece of this.callModel(selection, chatRequest)) {
          if (piece.text) {
            send({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: modelId,
              choices: [{ index: 0, delta: { content: piece.text }, finish_reason: null }],
            });
          }
        }
        send({
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: modelId,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        });
        response.end("data: [DONE]\n\n");
        return;
      }

      // 后端 parse_decision 只接受单个 JSON 对象；这里按 DeepSeek JSON 模式
      // 的兜底思路做提取、校验与一次重试，避免围栏/截断/空内容让审批误失败。
      const content = await this.completeJson(selection, chatRequest);
      sendJson(response, 200, {
        id: completionId,
        object: "chat.completion",
        created,
        model: modelId,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof HttpError) {
        sendOpenAiError(response, error.status, message);
      } else if (!response.headersSent) {
        sendOpenAiError(response, 500, message);
      }
    }
  }
}

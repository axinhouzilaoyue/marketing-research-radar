// OpenAI-compatible chat calls, always through receipts. One model serves the whole site: the
// deployment names it in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL, and the admin's model settings
// override that connection at call time.
import type { z } from "zod";
import { credential, modelCallsEnabled } from "../config.ts";
import { sha256 } from "../lib/ids.ts";
import {
  assertAccepted, ModelOutputError, ModelUnavailableError, paidRequest, ProviderRejectedError, rejectReceivedResponse,
  type ReceiptRequest,
} from "./receipts.ts";
import { serverModules, type ModelConnection } from "../modules.ts";

function extraFromEnv(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("LLM_EXTRA_JSON must be a JSON object, e.g. {\"enable_thinking\": false}");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("LLM_EXTRA_JSON must be a JSON object, e.g. {\"enable_thinking\": false}");
  }
  const reserved = ["model", "messages", "temperature", "max_tokens", "response_format", "stream"];
  const blocked = reserved.filter((key) => Object.hasOwn(parsed as object, key));
  if (blocked.length) throw new Error(`LLM_EXTRA_JSON cannot override ${blocked.join(", ")}`);
  return parsed as Record<string, unknown>;
}

function reasoningTokensFromEnv(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new Error("LLM_REASONING_TOKENS must be a non-negative integer, e.g. 4000");
  return Number(value);
}

interface ResolvedModel {
  service: string;
  baseUrl: string | null;
  apiKey: string | null;
  model: string;
  extra?: Record<string, unknown>;
  reasoningTokens?: number;
  jsonMode: boolean;
  callDefaults?: { temperature?: number; maxTokens?: number; timeoutMs?: number };
}

export interface ChatJsonOptions<S extends z.ZodType> {
  purpose: string;
  subject: string;
  promptVersion: string;
  system: string;
  user: string;
  schema: S;
  temperature?: number;
  maxTokens?: number;
  attemptTag?: string;
  timeoutMs?: number;
}

export interface ChatJsonResult<T> {
  data: T;
  receiptId: number;
  reused: boolean;
  model: string;
}

function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) throw new ModelOutputError("No JSON object in model output");
  const body = t.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    return JSON.parse(escapeControlCharsInStrings(body));
  }
}

/** Models sometimes emit raw newlines or tabs inside JSON strings; escape only those. */
export function escapeControlCharsInStrings(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
        continue;
      }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

export function rejectConnectFailure(error: unknown): never {
  if (isConnectFailure(error)) throw new ProviderRejectedError(`connect failed: ${String(error)}`, null, true);
  throw error;
}

export function isConnectFailure(error: unknown): boolean {
  const cause = (error as Error)?.cause ?? error;
  if (cause instanceof AggregateError) return cause.errors.length > 0 && cause.errors.every(isConnectFailure);
  const connection = cause as NodeJS.ErrnoException | undefined;
  return (connection?.code === "ETIMEDOUT" && connection.syscall === "connect") ||
    ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED"].includes(connection?.code ?? "");
}

function connectionDefaults(connection: ModelConnection): ResolvedModel["callDefaults"] {
  return {
    ...(connection.temperature !== undefined ? { temperature: connection.temperature } : {}),
    ...(connection.maxTokens !== undefined ? { maxTokens: connection.maxTokens } : {}),
    ...(connection.timeoutMs !== undefined ? { timeoutMs: connection.timeoutMs } : {}),
  };
}

async function resolveModel(): Promise<ResolvedModel> {
  for (const mod of serverModules()) {
    const connection = await mod.modelConnection?.();
    if (connection) {
      return {
        service: connection.service || "llm",
        baseUrl: connection.baseUrl,
        apiKey: connection.apiKey,
        model: connection.model,
        ...(connection.extra ? { extra: connection.extra } : {}),
        ...(connection.reasoningTokens !== undefined ? { reasoningTokens: connection.reasoningTokens } : {}),
        jsonMode: connection.jsonMode !== false,
        callDefaults: connectionDefaults(connection),
      };
    }
  }
  const extra = extraFromEnv(process.env.LLM_EXTRA_JSON);
  const reasoningTokens = reasoningTokensFromEnv(process.env.LLM_REASONING_TOKENS);
  return {
    service: "llm",
    baseUrl: credential("models", "LLM_BASE_URL"),
    apiKey: credential("models", "LLM_API_KEY"),
    model: process.env.LLM_MODEL ?? "",
    ...(extra ? { extra } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    jsonMode: process.env.LLM_JSON_MODE !== "false",
  };
}

function requestFor<S extends z.ZodType>(opts: ChatJsonOptions<S>, spec: ResolvedModel) {
  const temperature = opts.temperature ?? spec.callDefaults?.temperature ?? 0.2;
  // Never below 512: a smaller cap cut short structured answers down to an empty response.
  const maxTokens = Math.max(opts.maxTokens ?? spec.callDefaults?.maxTokens ?? 1500, 512) + (spec.reasoningTokens ?? 0);
  const systemHash = sha256(opts.system);
  const userHash = sha256(opts.user);
  const request: ReceiptRequest = {
    service: spec.service, model: spec.model, purpose: opts.purpose, subject: opts.subject,
    identity: { model: spec.model, promptVersion: opts.promptVersion, system: systemHash, user: userHash, temperature, maxTokens, extra: spec.extra ?? null },
    requestSummary: { promptVersion: opts.promptVersion, systemHash, userHash, userChars: opts.user.length, temperature, maxTokens },
    attemptTag: opts.attemptTag,
  };
  return { request, temperature, maxTokens };
}

const TIMEOUT_MS = 120_000;

export async function chatJson<S extends z.ZodType>(opts: ChatJsonOptions<S>): Promise<ChatJsonResult<z.infer<S>>> {
  if (!modelCallsEnabled()) throw new ModelUnavailableError("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
  const spec = await resolveModel();
  if (!spec.baseUrl || !spec.apiKey || !spec.model) {
    throw new ModelUnavailableError("Model is not configured (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL)");
  }
  const baseUrl = spec.baseUrl;
  const apiKey = spec.apiKey;

  const { request, temperature, maxTokens } = requestFor(opts, spec);
  const timeoutMs = opts.timeoutMs ?? spec.callDefaults?.timeoutMs ?? TIMEOUT_MS;
  const body: Record<string, unknown> = {
    model: spec.model,
    messages: [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.user },
    ],
    temperature,
    max_tokens: maxTokens,
    ...(spec.jsonMode ? { response_format: { type: "json_object" } } : {}),
    ...(spec.extra ?? {}),
  };

  const receipt = await paidRequest(request, async () => {
    const started = performance.now();
    let res: Response;
    let text: string;
    try {
      res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: request.deadline ?? AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
      assertAccepted(spec.service, res.status, text);
    } catch (error) {
      throw isConnectFailure(error) ? new ProviderRejectedError(`connect failed: ${String(error)}`, null, true) : error;
    }
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text);
      if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Expected a response object");
    } catch {
      json = { unparsable: text.slice(0, 20000) };
    }
    const finishReason = (json.choices as Array<{ finish_reason?: string }> | undefined)?.[0]?.finish_reason;
    if (finishReason === "content_filter" || finishReason === "sensitive") {
      throw new ProviderRejectedError(`${spec.service} finish_reason=${finishReason}: content_filter`, 200, false, false);
    }
    const usage = (json.usage as Record<string, unknown> | undefined) ?? null;
    return {
      response: { ...json, _latencyMs: Math.round(performance.now() - started) },
      requestId: (json.id as string | undefined) ?? res.headers.get("x-request-id"),
      usage,
      cost: null,
    };
  });

  const response = receipt.response as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }> };
  const content = response.choices?.[0]?.message?.content ?? "";
  let parsed: z.infer<S>;
  try {
    parsed = opts.schema.parse(extractJson(content));
  } catch (error) {
    const detail = response.choices?.[0]?.finish_reason === "length"
      ? `output token limit reached (finish_reason=length): a reasoning model may have spent it reasoning; give it room with LLM_REASONING_TOKENS. ${String(error)}`
      : String(error);
    await rejectReceivedResponse(receipt.receiptId, `unusable output: ${detail.slice(0, 500)}`);
    throw new ModelOutputError(`Model returned unusable output for ${opts.subject}: ${detail.slice(0, 300)}`, receipt.receiptId);
  }
  return { data: parsed, receiptId: receipt.receiptId, reused: receipt.reused, model: spec.model };
}

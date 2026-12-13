import crypto from "node:crypto";
import { signWebhookPayload } from "./signing.js";
import type { ReplayAttempt, WebhookProvider } from "./types.js";

const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

const SIGNATURE_HEADER_KEYS = new Set([
  "stripe-signature",
  "x-hub-signature-256",
  "x-shopify-hmac-sha256",
  "x-signature-256",
]);

export interface ReplayOptions {
  targetUrl: string;
  rawBody: string;
  headers: Record<string, string>;
  provider: WebhookProvider;
  secret?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

export async function executeReplay(options: ReplayOptions): Promise<ReplayAttempt> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.targetUrl);
  } catch {
    throw new Error(`Invalid target URL: '${options.targetUrl}'`);
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported target URL protocol '${parsedUrl.protocol}'. Use http: or https:.`);
  }

  const forwardHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (options.provider !== "none" && options.secret && SIGNATURE_HEADER_KEYS.has(lower)) continue;
    forwardHeaders[key] = value;
  }

  if (!Object.keys(forwardHeaders).some((k) => k.toLowerCase() === "content-type")) {
    forwardHeaders["content-type"] = "application/json";
  }

  const maxAttempts = Math.max(1, 1 + Math.min(options.maxRetries ?? 0, 5));
  const retryDelayMs = options.retryDelayMs ?? 150;
  const started = performance.now();
  const id = `rpl_${crypto.randomUUID().slice(0, 8)}`;

  let lastAttempt: ReplayAttempt | null = null;

  for (let attemptNum = 1; attemptNum <= maxAttempts; attemptNum += 1) {
    const attemptHeaders = { ...forwardHeaders };
    let signed = false;
    if (options.provider !== "none" && options.secret) {
      Object.assign(attemptHeaders, signWebhookPayload(options.rawBody, options.provider, options.secret));
      signed = true;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);

    try {
      const response = await fetch(parsedUrl.toString(), {
        method: "POST",
        headers: attemptHeaders,
        body: options.rawBody,
        signal: controller.signal,
      });
      const text = await response.text();
      lastAttempt = {
        id,
        targetUrl: parsedUrl.toString(),
        provider: options.provider,
        signed,
        statusCode: response.status,
        attemptsUsed: attemptNum,
        durationMs: Math.round(performance.now() - started),
        responseBody: text.slice(0, 4000),
        sentAt: new Date().toISOString(),
      };
      if (response.status < 500) {
        return lastAttempt;
      }
    } catch (err) {
      lastAttempt = {
        id,
        targetUrl: parsedUrl.toString(),
        provider: options.provider,
        signed,
        statusCode: null,
        attemptsUsed: attemptNum,
        durationMs: Math.round(performance.now() - started),
        responseBody: "",
        error: (err as Error).message,
        sentAt: new Date().toISOString(),
      };
    } finally {
      clearTimeout(timer);
    }

    if (attemptNum < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attemptNum));
    }
  }

  return lastAttempt!;
}

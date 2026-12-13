import crypto from "node:crypto";
import http from "node:http";
import { WEBHOOK_PRESETS } from "./presets.js";
import { executeReplay } from "./replay.js";
import { detectWebhookProvider, signWebhookPayload, verifyWebhookSignature } from "./signing.js";
import { WebhookStore } from "./store.js";
import type { CapturedWebhook, WebhookProvider } from "./types.js";
import { renderWorkbenchHtml } from "./ui.js";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Payload exceeds 1 MB limit."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function normalizeHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    out[k] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

export interface ServerOptions {
  port?: number;
  host?: string;
  targetUrl?: string;
  storeFile?: string | null;
  autoForward?: boolean;
  forwardProvider?: WebhookProvider;
  forwardSecret?: string;
}

export function createSignhookServer(options: ServerOptions = {}): {
  server: http.Server;
  store: WebhookStore;
} {
  const port = options.port ?? 4040;
  const defaultTarget = options.targetUrl ?? "http://localhost:3000/api/webhooks";
  const store = new WebhookStore({ filePath: options.storeFile ?? null });

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = reqUrl.pathname;
    const method = req.method ?? "GET";

    try {
      if (method === "GET" && pathname === "/") {
        const addr = server.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : port;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          renderWorkbenchHtml({
            port: actualPort,
            defaultTarget,
            presets: WEBHOOK_PRESETS,
          }),
        );
        return;
      }

      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, events: store.list().length });
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        sendJson(res, 200, { events: store.list() });
        return;
      }

      if (method === "DELETE" && pathname === "/api/events") {
        store.clear();
        sendJson(res, 200, { cleared: true });
        return;
      }

      if (pathname === "/in" || pathname.startsWith("/in/")) {
        const rawBody = await readBody(req);
        const headers = normalizeHeaders(req.headers);
        const channel = pathname.slice("/in".length).replace(/^\//, "") || "default";
        const query = Object.fromEntries(reqUrl.searchParams.entries());

        const captured: CapturedWebhook = {
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          channel,
          method,
          path: pathname,
          query,
          headers,
          rawBody,
          detectedProvider: detectWebhookProvider(headers),
          receivedAt: new Date().toISOString(),
          replays: [],
        };

        store.add(captured);

        if (options.autoForward && options.targetUrl) {
          const attempt = await executeReplay({
            targetUrl: options.targetUrl,
            rawBody,
            headers,
            provider: options.forwardProvider ?? "none",
            secret: options.forwardSecret,
          });
          store.addReplay(captured.id, attempt);
        }

        sendJson(res, 202, { accepted: true, eventId: captured.id, channel });
        return;
      }

      if (method === "POST" && pathname === "/api/presets") {
        const parsed = JSON.parse((await readBody(req)) || "{}") as { presetId?: string; secret?: string };
        const preset = WEBHOOK_PRESETS.find((p) => p.id === parsed.presetId) ?? WEBHOOK_PRESETS[0];
        const rawBody = JSON.stringify(preset.payload);
        const secret = parsed.secret ?? "whsec_signhook_demo";
        const sigHeaders = signWebhookPayload(rawBody, preset.provider, secret);
        const headers: Record<string, string> = {
          "content-type": "application/json",
          ...preset.extraHeaders,
          ...sigHeaders,
        };

        const event: CapturedWebhook = {
          id: `evt_${crypto.randomUUID().slice(0, 8)}`,
          channel: "preset",
          method: "POST",
          path: "/in/preset",
          query: {},
          headers,
          rawBody,
          detectedProvider: preset.provider,
          receivedAt: new Date().toISOString(),
          replays: [],
        };

        store.add(event);
        sendJson(res, 201, { event });
        return;
      }

      if (method === "POST" && pathname === "/api/verify") {
        const parsed = JSON.parse((await readBody(req)) || "{}") as {
          eventId?: string;
          provider?: WebhookProvider;
          secret?: string;
        };
        const ev = parsed.eventId ? store.get(parsed.eventId) : undefined;
        if (!ev) {
          sendJson(res, 404, { valid: false, reason: "Captured event not found." });
          return;
        }
        const result = verifyWebhookSignature(
          ev.rawBody,
          ev.headers,
          parsed.provider ?? ev.detectedProvider,
          parsed.secret ?? "",
        );
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/replay") {
        const parsed = JSON.parse((await readBody(req)) || "{}") as {
          eventId?: string;
          targetUrl?: string;
          provider?: WebhookProvider;
          secret?: string;
          rawBody?: string;
        };
        const ev = parsed.eventId ? store.get(parsed.eventId) : undefined;
        if (!ev) {
          sendJson(res, 404, { error: "Captured event not found." });
          return;
        }
        const targetUrl = parsed.targetUrl || defaultTarget;
        const attempt = await executeReplay({
          targetUrl,
          rawBody: parsed.rawBody ?? ev.rawBody,
          headers: ev.headers,
          provider: parsed.provider ?? ev.detectedProvider,
          secret: parsed.secret,
        });
        store.addReplay(ev.id, attempt);
        sendJson(res, 200, { attempt });
        return;
      }

      sendJson(res, 404, { error: "Route not found." });
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
    }
  });

  return { server, store };
}

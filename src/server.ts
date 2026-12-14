import crypto from "node:crypto";
import http from "node:http";
import { applyBillingWebhook, dispatchFailureAlert, PLAN_LIMITS, TenantStore } from "./cloud.js";
import { WEBHOOK_PRESETS } from "./presets.js";
import { executeReplay } from "./replay.js";
import {
  detectWebhookProvider,
  signWebhookPayload,
  SUPPORTED_PROVIDERS,
  verifyWebhookSignature,
} from "./signing.js";
import { WebhookStore } from "./store.js";
import type { CapturedWebhook, WebhookProvider } from "./types.js";
import { renderPricingHtml, renderWorkbenchHtml } from "./ui.js";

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
  tenantStoreFile?: string | null;
  cloudMode?: boolean;
  billingSecret?: string;
  proCheckoutUrl?: string;
  teamCheckoutUrl?: string;
  autoForward?: boolean;
  forwardProvider?: WebhookProvider;
  forwardSecret?: string;
  retryDelayMs?: number;
}

export function createSignhookServer(options: ServerOptions = {}): {
  server: http.Server;
  store: WebhookStore;
  tenantStore: TenantStore;
} {
  const port = options.port ?? 4040;
  const defaultTarget = options.targetUrl ?? "http://localhost:3000/api/webhooks";
  const cloudMode = Boolean(options.cloudMode);
  const billingSecret =
    options.billingSecret ??
    process.env.SIGNHOOK_BILLING_WEBHOOK_SECRET ??
    process.env.STRIPE_BILLING_WEBHOOK_SECRET ??
    process.env.RAZORPAY_WEBHOOK_SECRET ??
    process.env.LEMONSQUEEZY_WEBHOOK_SECRET ??
    "";
  const proCheckoutUrl =
    options.proCheckoutUrl ?? process.env.SIGNHOOK_PRO_CHECKOUT_URL ?? "https://github.com/sponsors/Aaryanvyas";
  const teamCheckoutUrl =
    options.teamCheckoutUrl ?? process.env.SIGNHOOK_TEAM_CHECKOUT_URL ?? "https://github.com/sponsors/Aaryanvyas";

  const store = new WebhookStore({ filePath: options.storeFile ?? null });
  const tenantStore = new TenantStore({ filePath: options.tenantStoreFile ?? null, cloudMode });

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = reqUrl.pathname;
    const method = req.method ?? "GET";

    try {
      if (method === "GET" && pathname === "/") {
        const addr = server.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : port;
        const ws = tenantStore.getOrCreate("default");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          renderWorkbenchHtml({
            port: actualPort,
            defaultTarget,
            presets: WEBHOOK_PRESETS,
            providers: SUPPORTED_PROVIDERS,
            cloudMode,
            planLabel: cloudMode ? ws.plan.toUpperCase() : "MIT LOCAL",
          }),
        );
        return;
      }

      if (method === "GET" && pathname === "/pricing") {
        const channel = reqUrl.searchParams.get("channel") || "default";
        const ws = tenantStore.getOrCreate(channel);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          renderPricingHtml({
            workspace: ws,
            cloudMode,
            proCheckoutUrl,
            teamCheckoutUrl,
          }),
        );
        return;
      }

      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, cloudMode, events: store.list().length });
        return;
      }

      if (method === "GET" && pathname === "/api/tenants/current") {
        const channel = reqUrl.searchParams.get("channel") || "default";
        const workspace = tenantStore.getOrCreate(channel);
        sendJson(res, 200, { cloudMode, workspace, limits: PLAN_LIMITS[workspace.plan] });
        return;
      }

      if (method === "POST" && pathname === "/api/tenants/settings") {
        const parsed = JSON.parse((await readBody(req)) || "{}") as {
          channel?: string;
          alertWebhookUrl?: string;
        };
        const workspace = tenantStore.updateSettings(parsed.channel || "default", {
          alertWebhookUrl: parsed.alertWebhookUrl,
        });
        sendJson(res, 200, { workspace });
        return;
      }

      if (method === "POST" && pathname === "/api/billing/webhook") {
        if (!billingSecret) {
          sendJson(res, 503, { error: "SIGNHOOK_BILLING_WEBHOOK_SECRET is not configured." });
          return;
        }
        const rawBody = await readBody(req);
        const headers = normalizeHeaders(req.headers);
        const result = applyBillingWebhook({ rawBody, headers, billingSecret, tenantStore });
        sendJson(res, result.status, result);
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

        const quota = tenantStore.canIngest(channel);
        if (!quota.allowed) {
          sendJson(res, 429, {
            error: `Channel '${channel}' reached its '${quota.workspace.plan}' plan limit of ${quota.limit} monthly ingests. Upgrade at /pricing.`,
          });
          return;
        }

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
        const workspace = tenantStore.recordIngest(channel);

        if (options.autoForward && options.targetUrl) {
          const attempt = await executeReplay({
            targetUrl: options.targetUrl,
            rawBody,
            headers,
            provider: options.forwardProvider ?? "none",
            secret: options.forwardSecret,
            maxRetries: PLAN_LIMITS[workspace.plan].maxRetries,
            retryDelayMs: options.retryDelayMs,
          });
          store.addReplay(captured.id, attempt);
          tenantStore.recordReplay(channel);
          await dispatchFailureAlert(workspace, captured, attempt);
        }

        sendJson(res, 202, { accepted: true, eventId: captured.id, channel, plan: workspace.plan });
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
          channel: "default",
          method: "POST",
          path: "/in/default",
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
          maxRetries?: number;
        };
        const ev = parsed.eventId ? store.get(parsed.eventId) : undefined;
        if (!ev) {
          sendJson(res, 404, { error: "Captured event not found." });
          return;
        }

        const replayQuota = tenantStore.canReplay(ev.channel);
        if (!replayQuota.allowed) {
          sendJson(res, 429, {
            error: `Channel '${ev.channel}' reached its '${replayQuota.workspace.plan}' replay limit (${replayQuota.limit}). Upgrade at /pricing.`,
          });
          return;
        }

        const planMaxRetries = PLAN_LIMITS[replayQuota.workspace.plan].maxRetries;
        const maxRetries = Math.min(parsed.maxRetries ?? planMaxRetries, planMaxRetries);

        const targetUrl = parsed.targetUrl || defaultTarget;
        const attempt = await executeReplay({
          targetUrl,
          rawBody: parsed.rawBody ?? ev.rawBody,
          headers: ev.headers,
          provider: parsed.provider ?? ev.detectedProvider,
          secret: parsed.secret,
          maxRetries,
          retryDelayMs: options.retryDelayMs,
        });
        store.addReplay(ev.id, attempt);
        const ws = tenantStore.recordReplay(ev.channel);
        await dispatchFailureAlert(ws, ev, attempt);
        sendJson(res, 200, { attempt });
        return;
      }

      sendJson(res, 404, { error: "Route not found." });
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
    }
  });

  return { server, store, tenantStore };
}

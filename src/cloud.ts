import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { verifyWebhookSignature } from "./signing.js";
import type { CapturedWebhook, PlanTier, ReplayAttempt, TenantWorkspace } from "./types.js";

export interface PlanLimits {
  monthlyIngests: number;
  monthlyReplays: number;
  maxRetries: number;
  failureAlerts: boolean;
  priceMonthlyUsd: number;
}

export const PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
  free: {
    monthlyIngests: 500,
    monthlyReplays: 100,
    maxRetries: 0,
    failureAlerts: false,
    priceMonthlyUsd: 0,
  },
  pro: {
    monthlyIngests: 25_000,
    monthlyReplays: 10_000,
    maxRetries: 3,
    failureAlerts: true,
    priceMonthlyUsd: 9,
  },
  team: {
    monthlyIngests: 250_000,
    monthlyReplays: 100_000,
    maxRetries: 5,
    failureAlerts: true,
    priceMonthlyUsd: 29,
  },
};

export class TenantStore {
  private readonly filePath: string | null;
  private readonly cloudMode: boolean;
  private tenants = new Map<string, TenantWorkspace>();

  constructor(options: { filePath?: string | null; cloudMode?: boolean } = {}) {
    this.filePath = options.filePath ?? null;
    this.cloudMode = Boolean(options.cloudMode);
    this.load();
    this.getOrCreate("default");
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const rows = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(rows)) {
        for (const row of rows as TenantWorkspace[]) {
          if (row?.channel) this.tenants.set(row.channel, row);
        }
      }
    } catch {
      this.tenants.clear();
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...this.tenants.values()], null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  isCloudMode(): boolean {
    return this.cloudMode;
  }

  getOrCreate(channel: string): TenantWorkspace {
    const clean = channel.trim() || "default";
    let existing = this.tenants.get(clean);
    if (!existing) {
      existing = {
        channel: clean,
        apiKey: `sh_live_${crypto.randomBytes(12).toString("hex")}`,
        plan: this.cloudMode ? "free" : "team",
        ingestCount: 0,
        replayCount: 0,
        updatedAt: new Date().toISOString(),
      };
      this.tenants.set(clean, existing);
      this.persist();
    }
    return existing;
  }

  canIngest(channel: string): { allowed: boolean; workspace: TenantWorkspace; limit: number } {
    const ws = this.getOrCreate(channel);
    if (!this.cloudMode) return { allowed: true, workspace: ws, limit: Number.POSITIVE_INFINITY };
    const limit = PLAN_LIMITS[ws.plan].monthlyIngests;
    return { allowed: ws.ingestCount < limit, workspace: ws, limit };
  }

  recordIngest(channel: string): TenantWorkspace {
    const ws = this.getOrCreate(channel);
    ws.ingestCount += 1;
    ws.updatedAt = new Date().toISOString();
    this.persist();
    return ws;
  }

  canReplay(channel: string): { allowed: boolean; workspace: TenantWorkspace; limit: number } {
    const ws = this.getOrCreate(channel);
    if (!this.cloudMode) return { allowed: true, workspace: ws, limit: Number.POSITIVE_INFINITY };
    const limit = PLAN_LIMITS[ws.plan].monthlyReplays;
    return { allowed: ws.replayCount < limit, workspace: ws, limit };
  }

  recordReplay(channel: string): TenantWorkspace {
    const ws = this.getOrCreate(channel);
    ws.replayCount += 1;
    ws.updatedAt = new Date().toISOString();
    this.persist();
    return ws;
  }

  setPlan(channel: string, plan: PlanTier, meta: { customerEmail?: string; stripeCustomerId?: string } = {}): TenantWorkspace {
    const ws = this.getOrCreate(channel);
    ws.plan = plan;
    if (meta.customerEmail) ws.customerEmail = meta.customerEmail;
    if (meta.stripeCustomerId) ws.stripeCustomerId = meta.stripeCustomerId;
    ws.updatedAt = new Date().toISOString();
    this.persist();
    return ws;
  }

  updateSettings(channel: string, settings: { alertWebhookUrl?: string }): TenantWorkspace {
    const ws = this.getOrCreate(channel);
    if (settings.alertWebhookUrl !== undefined) {
      const trimmed = settings.alertWebhookUrl.trim();
      if (trimmed) {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("Alert webhook URL must use http:// or https://");
        }
        ws.alertWebhookUrl = parsed.toString();
      } else {
        delete ws.alertWebhookUrl;
      }
    }
    ws.updatedAt = new Date().toISOString();
    this.persist();
    return ws;
  }
}

export function applyBillingWebhook(options: {
  rawBody: string;
  headers: Record<string, string>;
  billingSecret: string;
  tenantStore: TenantStore;
}): { ok: boolean; status: number; message: string; workspace?: TenantWorkspace } {
  const verify = verifyWebhookSignature(
    options.rawBody,
    options.headers,
    "stripe",
    options.billingSecret,
  );
  if (!verify.valid) {
    return { ok: false, status: 401, message: verify.reason };
  }

  let event: {
    type?: string;
    data?: {
      object?: {
        customer?: string;
        customer_email?: string;
        metadata?: { channel?: string; plan?: string };
      };
    };
  };
  try {
    event = JSON.parse(options.rawBody);
  } catch {
    return { ok: false, status: 400, message: "Invalid JSON billing payload." };
  }

  const obj = event.data?.object ?? {};
  const channel = obj.metadata?.channel || "default";
  const rawPlan = obj.metadata?.plan;
  const plan: PlanTier = rawPlan === "team" || rawPlan === "pro" ? rawPlan : "pro";

  if (event.type === "checkout.session.completed" || event.type === "customer.subscription.updated") {
    const ws = options.tenantStore.setPlan(channel, plan, {
      customerEmail: obj.customer_email,
      stripeCustomerId: obj.customer,
    });
    return { ok: true, status: 200, message: `Upgraded channel '${channel}' to '${ws.plan}'.`, workspace: ws };
  }

  if (event.type === "customer.subscription.deleted") {
    const ws = options.tenantStore.setPlan(channel, "free");
    return { ok: true, status: 200, message: `Downgraded channel '${channel}' to 'free'.`, workspace: ws };
  }

  return { ok: true, status: 200, message: `Ignored event '${event.type ?? "unknown"}'.` };
}

export async function dispatchFailureAlert(
  workspace: TenantWorkspace,
  event: CapturedWebhook,
  attempt: ReplayAttempt,
): Promise<boolean> {
  if (!workspace.alertWebhookUrl) return false;
  if (!PLAN_LIMITS[workspace.plan].failureAlerts) return false;

  const isFailed = attempt.statusCode === null || attempt.statusCode >= 500;
  if (!isFailed) return false;

  const summary =
    attempt.statusCode === null
      ? `SignHook alert: replay ${attempt.id} failed (${attempt.error ?? "network error"}) for channel '${event.channel}'`
      : `SignHook alert: ${attempt.targetUrl} returned HTTP ${attempt.statusCode} after ${attempt.attemptsUsed} attempt(s)`;

  try {
    const res = await fetch(workspace.alertWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: summary,
        content: summary,
        channel: event.channel,
        eventId: event.id,
        attempt,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

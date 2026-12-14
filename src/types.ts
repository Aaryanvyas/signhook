export type WebhookProvider =
  | "stripe"
  | "razorpay"
  | "github"
  | "shopify"
  | "slack"
  | "linear"
  | "svix"
  | "hmac-sha256"
  | "none";

export type PlanTier = "free" | "pro" | "team";

export interface TenantWorkspace {
  channel: string;
  apiKey: string;
  plan: PlanTier;
  customerEmail?: string;
  stripeCustomerId?: string;
  alertWebhookUrl?: string;
  ingestCount: number;
  replayCount: number;
  updatedAt: string;
}

export interface ReplayAttempt {
  id: string;
  targetUrl: string;
  provider: WebhookProvider;
  signed: boolean;
  statusCode: number | null;
  attemptsUsed: number;
  durationMs: number;
  responseBody: string;
  error?: string;
  sentAt: string;
}

export interface CapturedWebhook {
  id: string;
  channel: string;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  rawBody: string;
  detectedProvider: WebhookProvider;
  receivedAt: string;
  replays: ReplayAttempt[];
}

export interface SignatureVerifyResult {
  valid: boolean;
  provider: WebhookProvider;
  headerName: string;
  reason: string;
}

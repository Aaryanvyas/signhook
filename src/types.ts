export type WebhookProvider = "stripe" | "github" | "shopify" | "hmac-sha256" | "none";

export interface ReplayAttempt {
  id: string;
  targetUrl: string;
  provider: WebhookProvider;
  signed: boolean;
  statusCode: number | null;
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

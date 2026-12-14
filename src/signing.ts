import crypto from "node:crypto";
import type { SignatureVerifyResult, WebhookProvider } from "./types.js";

export const SUPPORTED_PROVIDERS: readonly WebhookProvider[] = [
  "stripe",
  "razorpay",
  "github",
  "shopify",
  "slack",
  "linear",
  "svix",
  "hmac-sha256",
  "none",
];

export const PROVIDER_SIGNATURE_HEADERS: Record<WebhookProvider, string> = {
  stripe: "Stripe-Signature",
  razorpay: "X-Razorpay-Signature",
  github: "X-Hub-Signature-256",
  shopify: "X-Shopify-Hmac-Sha256",
  slack: "X-Slack-Signature",
  linear: "Linear-Signature",
  svix: "svix-signature",
  "hmac-sha256": "X-Signature-256",
  none: "",
};

const SIMPLE_HEX_HMAC_SPECS: Partial<
  Record<WebhookProvider, { headerName: string; prefix: string; label: string }>
> = {
  github: { headerName: "X-Hub-Signature-256", prefix: "sha256=", label: "GitHub sha256" },
  razorpay: { headerName: "X-Razorpay-Signature", prefix: "", label: "Razorpay HMAC-SHA256" },
  linear: { headerName: "Linear-Signature", prefix: "", label: "Linear HMAC-SHA256" },
  "hmac-sha256": { headerName: "X-Signature-256", prefix: "sha256=", label: "generic HMAC-SHA256" },
};

export function getHeaderCaseInsensitive(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex.trim().toLowerCase(), "hex");
    const b = Buffer.from(bHex.trim().toLowerCase(), "hex");
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function timingSafeBase64Equals(aB64: string, bB64: string): boolean {
  try {
    const a = Buffer.from(aB64.trim(), "base64");
    const b = Buffer.from(bB64.trim(), "base64");
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function decodeSvixSecret(secret: string): Buffer {
  const trimmed = secret.trim();
  if (trimmed.startsWith("whsec_")) {
    return Buffer.from(trimmed.slice("whsec_".length), "base64");
  }
  return Buffer.from(trimmed, "utf8");
}

function isTimestampWithinTolerance(timestampUnix: number, toleranceSeconds: number, nowUnix: number): boolean {
  if (toleranceSeconds <= 0) return true;
  return Math.abs(nowUnix - timestampUnix) <= toleranceSeconds;
}

export function detectWebhookProvider(headers: Record<string, string>): WebhookProvider {
  if (getHeaderCaseInsensitive(headers, "stripe-signature")) return "stripe";
  if (getHeaderCaseInsensitive(headers, "x-razorpay-signature")) return "razorpay";
  if (getHeaderCaseInsensitive(headers, "x-hub-signature-256")) return "github";
  if (getHeaderCaseInsensitive(headers, "x-shopify-hmac-sha256")) return "shopify";
  if (getHeaderCaseInsensitive(headers, "x-slack-signature")) return "slack";
  if (getHeaderCaseInsensitive(headers, "linear-signature")) return "linear";
  if (getHeaderCaseInsensitive(headers, "svix-signature")) return "svix";
  if (getHeaderCaseInsensitive(headers, "x-signature-256")) return "hmac-sha256";
  return "none";
}

export function signWebhookPayload(
  rawBody: string,
  provider: WebhookProvider,
  secret: string,
  timestampUnix: number = Math.floor(Date.now() / 1000),
  options: { svixId?: string } = {},
): Record<string, string> {
  if (provider === "none") return {};
  if (!secret) {
    throw new Error(`Signing secret is required for provider '${provider}'.`);
  }

  if (provider === "stripe") {
    const sig = crypto.createHmac("sha256", secret).update(`${timestampUnix}.${rawBody}`, "utf8").digest("hex");
    return { "Stripe-Signature": `t=${timestampUnix},v1=${sig}` };
  }

  if (provider === "slack") {
    const ts = String(timestampUnix);
    const sig = crypto.createHmac("sha256", secret).update(`v0:${ts}:${rawBody}`, "utf8").digest("hex");
    return {
      "X-Slack-Request-Timestamp": ts,
      "X-Slack-Signature": `v0=${sig}`,
    };
  }

  if (provider === "svix") {
    const svixId = options.svixId ?? `msg_${timestampUnix}_signhook`;
    const ts = String(timestampUnix);
    const key = decodeSvixSecret(secret);
    const sig = crypto.createHmac("sha256", key).update(`${svixId}.${ts}.${rawBody}`, "utf8").digest("base64");
    return {
      "svix-id": svixId,
      "svix-timestamp": ts,
      "svix-signature": `v1,${sig}`,
    };
  }

  if (provider === "shopify") {
    const sig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
    return { "X-Shopify-Hmac-Sha256": sig };
  }

  const hexSpec = SIMPLE_HEX_HMAC_SPECS[provider] ?? { headerName: "X-Signature-256", prefix: "sha256=", label: "HMAC" };
  const sig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return { [hexSpec.headerName]: `${hexSpec.prefix}${sig}` };
}

export function verifyWebhookSignature(
  rawBody: string,
  headers: Record<string, string>,
  provider: WebhookProvider,
  secret: string,
  options: { toleranceSeconds?: number; nowUnix?: number } = {},
): SignatureVerifyResult {
  if (provider === "none") {
    return { valid: true, provider, headerName: "", reason: "Unsigned payload (provider 'none')." };
  }

  if (!secret) {
    return { valid: false, provider, headerName: "", reason: "Provide a webhook secret to verify." };
  }

  const tolerance = options.toleranceSeconds ?? 300;
  const nowUnix = options.nowUnix ?? Math.floor(Date.now() / 1000);

  if (provider === "stripe") {
    const header = getHeaderCaseInsensitive(headers, "stripe-signature");
    if (!header) {
      return { valid: false, provider, headerName: "Stripe-Signature", reason: "Missing Stripe-Signature header." };
    }
    const parts = Object.fromEntries(
      header.split(",").map((part) => {
        const idx = part.indexOf("=");
        return idx === -1 ? [part.trim(), ""] : [part.slice(0, idx).trim(), part.slice(idx + 1).trim()];
      }),
    );
    const t = Number(parts.t);
    const v1Signatures = header
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.startsWith("v1="))
      .map((p) => p.slice(3));

    if (!Number.isFinite(t) || v1Signatures.length === 0) {
      return { valid: false, provider, headerName: "Stripe-Signature", reason: "Malformed Stripe-Signature header." };
    }

    const expected = crypto.createHmac("sha256", secret).update(`${parts.t}.${rawBody}`, "utf8").digest("hex");
    if (!v1Signatures.some((sig) => timingSafeHexEquals(sig, expected))) {
      return { valid: false, provider, headerName: "Stripe-Signature", reason: "HMAC digest mismatch." };
    }

    if (!isTimestampWithinTolerance(t, tolerance, nowUnix)) {
      return {
        valid: false,
        provider,
        headerName: "Stripe-Signature",
        reason: `Signature digest matches, but timestamp t=${t} exceeds ${tolerance}s tolerance.`,
      };
    }

    return { valid: true, provider, headerName: "Stripe-Signature", reason: "Valid Stripe v1 signature." };
  }

  if (provider === "slack") {
    const header = getHeaderCaseInsensitive(headers, "x-slack-signature");
    const tsHeader = getHeaderCaseInsensitive(headers, "x-slack-request-timestamp");
    if (!header || !header.startsWith("v0=") || !tsHeader) {
      return {
        valid: false,
        provider,
        headerName: "X-Slack-Signature",
        reason: "Missing X-Slack-Signature or X-Slack-Request-Timestamp header.",
      };
    }
    const tsNum = Number(tsHeader);
    if (!Number.isFinite(tsNum)) {
      return { valid: false, provider, headerName: "X-Slack-Signature", reason: "Invalid X-Slack-Request-Timestamp." };
    }
    const expected = crypto.createHmac("sha256", secret).update(`v0:${tsHeader.trim()}:${rawBody}`, "utf8").digest("hex");
    if (!timingSafeHexEquals(header.slice(3), expected)) {
      return { valid: false, provider, headerName: "X-Slack-Signature", reason: "HMAC digest mismatch." };
    }
    if (!isTimestampWithinTolerance(tsNum, tolerance, nowUnix)) {
      return {
        valid: false,
        provider,
        headerName: "X-Slack-Signature",
        reason: `Signature digest matches, but Slack timestamp exceeds ${tolerance}s tolerance.`,
      };
    }
    return { valid: true, provider, headerName: "X-Slack-Signature", reason: "Valid Slack v0 signature." };
  }

  if (provider === "svix") {
    const sigHeader = getHeaderCaseInsensitive(headers, "svix-signature");
    const svixId = getHeaderCaseInsensitive(headers, "svix-id");
    const svixTs = getHeaderCaseInsensitive(headers, "svix-timestamp");
    if (!sigHeader || !svixId || !svixTs) {
      return {
        valid: false,
        provider,
        headerName: "svix-signature",
        reason: "Missing svix-id, svix-timestamp, or svix-signature header.",
      };
    }
    const tsNum = Number(svixTs);
    if (!Number.isFinite(tsNum)) {
      return { valid: false, provider, headerName: "svix-signature", reason: "Invalid svix-timestamp." };
    }
    const candidates = sigHeader
      .trim()
      .split(/\s+/)
      .filter((token) => token.startsWith("v1,"))
      .map((token) => token.slice(3));
    if (candidates.length === 0) {
      return { valid: false, provider, headerName: "svix-signature", reason: "No v1 signature entries found." };
    }
    const expected = crypto
      .createHmac("sha256", decodeSvixSecret(secret))
      .update(`${svixId.trim()}.${svixTs.trim()}.${rawBody}`, "utf8")
      .digest("base64");
    if (!candidates.some((c) => timingSafeBase64Equals(c, expected))) {
      return { valid: false, provider, headerName: "svix-signature", reason: "HMAC digest mismatch." };
    }
    if (!isTimestampWithinTolerance(tsNum, tolerance, nowUnix)) {
      return {
        valid: false,
        provider,
        headerName: "svix-signature",
        reason: `Signature digest matches, but svix-timestamp exceeds ${tolerance}s tolerance.`,
      };
    }
    return { valid: true, provider, headerName: "svix-signature", reason: "Valid Svix/Clerk v1 signature." };
  }

  if (provider === "shopify") {
    const header = getHeaderCaseInsensitive(headers, "x-shopify-hmac-sha256");
    if (!header) {
      return { valid: false, provider, headerName: "X-Shopify-Hmac-Sha256", reason: "Missing X-Shopify-Hmac-Sha256 header." };
    }
    const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
    const ok = timingSafeBase64Equals(header, expected);
    return {
      valid: ok,
      provider,
      headerName: "X-Shopify-Hmac-Sha256",
      reason: ok ? "Valid Shopify base64 HMAC signature." : "HMAC digest mismatch.",
    };
  }

  const hexSpec = SIMPLE_HEX_HMAC_SPECS[provider] ?? {
    headerName: "X-Signature-256",
    prefix: "sha256=",
    label: "generic HMAC-SHA256",
  };
  const header = getHeaderCaseInsensitive(headers, hexSpec.headerName);
  if (!header) {
    return {
      valid: false,
      provider,
      headerName: hexSpec.headerName,
      reason: `Missing ${hexSpec.headerName} header.`,
    };
  }
  if (hexSpec.prefix && provider === "github" && !header.startsWith(hexSpec.prefix)) {
    return {
      valid: false,
      provider,
      headerName: hexSpec.headerName,
      reason: `Missing or invalid ${hexSpec.headerName} header.`,
    };
  }
  const suppliedHex =
    hexSpec.prefix && header.startsWith(hexSpec.prefix) ? header.slice(hexSpec.prefix.length) : header;
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const ok = timingSafeHexEquals(suppliedHex, expected);
  return {
    valid: ok,
    provider,
    headerName: hexSpec.headerName,
    reason: ok ? `Valid ${hexSpec.label} signature.` : "HMAC digest mismatch.",
  };
}

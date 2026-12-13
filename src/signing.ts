import crypto from "node:crypto";
import type { SignatureVerifyResult, WebhookProvider } from "./types.js";

function getHeaderCaseInsensitive(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex.trim().toLowerCase(), "hex");
    const b = Buffer.from(bHex.trim().toLowerCase(), "hex");
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function timingSafeBase64Equals(aB64: string, bB64: string): boolean {
  try {
    const a = Buffer.from(aB64.trim(), "base64");
    const b = Buffer.from(bB64.trim(), "base64");
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function detectWebhookProvider(headers: Record<string, string>): WebhookProvider {
  if (getHeaderCaseInsensitive(headers, "stripe-signature")) return "stripe";
  if (getHeaderCaseInsensitive(headers, "x-hub-signature-256")) return "github";
  if (getHeaderCaseInsensitive(headers, "x-shopify-hmac-sha256")) return "shopify";
  if (getHeaderCaseInsensitive(headers, "x-signature-256")) return "hmac-sha256";
  return "none";
}

export function signWebhookPayload(
  rawBody: string,
  provider: WebhookProvider,
  secret: string,
  timestampUnix: number = Math.floor(Date.now() / 1000),
): Record<string, string> {
  if (provider === "none") return {};
  if (!secret) {
    throw new Error(`Signing secret is required for provider '${provider}'.`);
  }

  if (provider === "stripe") {
    const signedPayload = `${timestampUnix}.${rawBody}`;
    const sig = crypto.createHmac("sha256", secret).update(signedPayload, "utf8").digest("hex");
    return { "Stripe-Signature": `t=${timestampUnix},v1=${sig}` };
  }

  if (provider === "github") {
    const sig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    return { "X-Hub-Signature-256": `sha256=${sig}` };
  }

  if (provider === "shopify") {
    const sig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
    return { "X-Shopify-Hmac-Sha256": sig };
  }

  const sig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return { "X-Signature-256": `sha256=${sig}` };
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
    const matched = v1Signatures.some((sig) => timingSafeHexEquals(sig, expected));
    if (!matched) {
      return { valid: false, provider, headerName: "Stripe-Signature", reason: "HMAC digest mismatch." };
    }

    const tolerance = options.toleranceSeconds ?? 300;
    if (tolerance > 0) {
      const now = options.nowUnix ?? Math.floor(Date.now() / 1000);
      if (Math.abs(now - t) > tolerance) {
        return {
          valid: false,
          provider,
          headerName: "Stripe-Signature",
          reason: `Signature digest matches, but timestamp t=${t} exceeds ${tolerance}s tolerance.`,
        };
      }
    }

    return { valid: true, provider, headerName: "Stripe-Signature", reason: "Valid Stripe v1 signature." };
  }

  if (provider === "github") {
    const header = getHeaderCaseInsensitive(headers, "x-hub-signature-256");
    if (!header || !header.startsWith("sha256=")) {
      return {
        valid: false,
        provider,
        headerName: "X-Hub-Signature-256",
        reason: "Missing or invalid X-Hub-Signature-256 header.",
      };
    }
    const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    const ok = timingSafeHexEquals(header.slice("sha256=".length), expected);
    return {
      valid: ok,
      provider,
      headerName: "X-Hub-Signature-256",
      reason: ok ? "Valid GitHub sha256 signature." : "HMAC digest mismatch.",
    };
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

  const header = getHeaderCaseInsensitive(headers, "x-signature-256");
  if (!header) {
    return { valid: false, provider, headerName: "X-Signature-256", reason: "Missing X-Signature-256 header." };
  }
  const suppliedHex = header.startsWith("sha256=") ? header.slice("sha256=".length) : header;
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const ok = timingSafeHexEquals(suppliedHex, expected);
  return {
    valid: ok,
    provider,
    headerName: "X-Signature-256",
    reason: ok ? "Valid generic HMAC-SHA256 signature." : "HMAC digest mismatch.",
  };
}

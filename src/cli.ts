#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createSignhookServer } from "./server.js";
import { PROVIDER_SIGNATURE_HEADERS, signWebhookPayload, verifyWebhookSignature } from "./signing.js";
import type { WebhookProvider } from "./types.js";

const VERSION = "0.2.0";

const HELP_TEXT = `signhook v${VERSION} — Webhook inspector, cryptographic re-signer & localhost replay workbench.

Usage:
  signhook [start] [options]
  signhook sign --provider <stripe|razorpay|github|shopify|slack|linear|svix|hmac-sha256> --secret <sec> --file <payload.json>
  signhook verify --provider <stripe|razorpay|github|shopify|slack|linear|svix|hmac-sha256> --secret <sec> --header <sig> --file <payload.json>

Options:
  --port <num>            Port for the workbench & capture server (default: process.env.PORT or 4040)
  --host <addr>           Bind address (default: 127.0.0.1; use 0.0.0.0 in Cloud/Docker)
  --cloud                 Enable multi-tenant Cloud quota & Pro/Team billing enforcement
  --target <url>          Default target URL for localhost replays (default: http://localhost:3000/api/webhooks)
  --store <path>          Persist captured webhooks to JSON file (default: <SIGNHOOK_DATA_DIR or .signhook>/events.json)
  --no-store              Keep captured events in memory only
  --forward               Immediately forward captured /in/* requests to --target
  --provider <name>       Provider signing format: stripe | razorpay | github | shopify | slack | linear | svix | hmac-sha256 | none
  --secret <value>        Signing secret for re-signing / verifying
  --file <path>           JSON payload file for 'sign' or 'verify'
  --header <value>        Signature header value for 'verify'
  --timestamp <unix>      Explicit Unix timestamp for Stripe / Slack / Svix signing or verification
  --svix-id <id>          Explicit svix-id header for Svix / Clerk signing or verification
  -h, --help              Show this help message
  -v, --version           Show version number
`;

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1) : undefined;
}

export function runCli(argv: string[] = process.argv.slice(2)): number | Promise<number> {
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log(HELP_TEXT);
    return 0;
  }
  if (argv.includes("-v") || argv.includes("--version")) {
    console.log(VERSION);
    return 0;
  }

  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "start";

  if (command === "sign") {
    const provider = (getArg(argv, "--provider") ?? "stripe") as WebhookProvider;
    const secret = getArg(argv, "--secret") ?? "";
    const filePath = getArg(argv, "--file");
    if (!filePath) {
      console.error("Error: --file <payload.json> is required for 'sign'.");
      return 2;
    }
    const rawBody = fs.readFileSync(path.resolve(filePath), "utf8");
    const tsArg = getArg(argv, "--timestamp");
    const tsUnix = tsArg ? Number(tsArg) : undefined;
    const svixId = getArg(argv, "--svix-id");
    const headers = signWebhookPayload(rawBody, provider, secret, tsUnix, { svixId });
    console.log(JSON.stringify(headers, null, 2));
    return 0;
  }

  if (command === "verify") {
    const provider = (getArg(argv, "--provider") ?? "stripe") as WebhookProvider;
    const secret = getArg(argv, "--secret") ?? "";
    const headerVal = getArg(argv, "--header") ?? "";
    const filePath = getArg(argv, "--file");
    if (!filePath || !headerVal) {
      console.error("Error: --file <payload.json> and --header <sig> are required for 'verify'.");
      return 2;
    }
    const rawBody = fs.readFileSync(path.resolve(filePath), "utf8");
    const sigHeaderName = PROVIDER_SIGNATURE_HEADERS[provider];
    const headers: Record<string, string> = sigHeaderName ? { [sigHeaderName]: headerVal } : {};
    const tsArg = getArg(argv, "--timestamp");
    if (provider === "slack" && tsArg) headers["X-Slack-Request-Timestamp"] = tsArg;
    if (provider === "svix") {
      if (tsArg) headers["svix-timestamp"] = tsArg;
      const svixId = getArg(argv, "--svix-id");
      if (svixId) headers["svix-id"] = svixId;
    }
    const result = verifyWebhookSignature(rawBody, headers, provider, secret);
    console.log(JSON.stringify(result, null, 2));
    return result.valid ? 0 : 1;
  }

  if (command !== "start") {
    console.error(`Unknown command '${command}'. Run 'signhook --help' for usage.`);
    return 2;
  }

  const port = Number(getArg(argv, "--port") ?? process.env.PORT ?? "4040");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error("Error: --port must be a valid TCP port (0-65535).");
    return 2;
  }

  const cloudMode = argv.includes("--cloud") || process.env.SIGNHOOK_CLOUD_MODE === "true";
  const host = getArg(argv, "--host") ?? (cloudMode ? "0.0.0.0" : "127.0.0.1");
  const targetUrl = getArg(argv, "--target") ?? "http://localhost:3000/api/webhooks";
  const dataDir = process.env.SIGNHOOK_DATA_DIR || ".signhook";
  const storeFile = argv.includes("--no-store")
    ? null
    : path.resolve(getArg(argv, "--store") ?? path.join(dataDir, "events.json"));
  const tenantStoreFile = argv.includes("--no-store")
    ? null
    : path.resolve(path.dirname(storeFile ?? path.join(dataDir, "events.json")), "tenants.json");
  const autoForward = argv.includes("--forward");
  const forwardProvider = (getArg(argv, "--provider") ?? "none") as WebhookProvider;
  const forwardSecret = getArg(argv, "--secret");

  const { server } = createSignhookServer({
    port,
    host,
    targetUrl,
    storeFile,
    tenantStoreFile,
    cloudMode,
    autoForward,
    forwardProvider,
    forwardSecret,
  });

  server.listen(port, host, () => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : port;
    console.log(`SignHook workbench listening at http://${host}:${boundPort}`);
    console.log(`Capture endpoint:           POST http://${host}:${boundPort}/in/default`);
    console.log(`Pricing / Cloud plans:      http://${host}:${boundPort}/pricing`);
    console.log(`Default replay target:      ${targetUrl}`);
  });

  return 0;
}

const isMainModule =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isMainModule) {
  const code = runCli();
  if (typeof code === "number" && code !== 0) {
    process.exitCode = code;
  }
}

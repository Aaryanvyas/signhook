import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  createSignhookServer,
  detectWebhookProvider,
  runCli,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../index.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("signing and verification", () => {
  it("signs and verifies Stripe, GitHub, Shopify, and generic HMAC webhooks", () => {
    const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const secret = "whsec_unit_test_secret";
    const nowUnix = 1797200000;

    for (const provider of ["stripe", "github", "shopify", "hmac-sha256"] as const) {
      const headers = signWebhookPayload(body, provider, secret, nowUnix);
      assert.equal(detectWebhookProvider(headers), provider);

      const ok = verifyWebhookSignature(body, headers, provider, secret, { nowUnix });
      assert.equal(ok.valid, true, `${provider} should validate`);

      const tampered = verifyWebhookSignature(`${body} `, headers, provider, secret, { nowUnix });
      assert.equal(tampered.valid, false, `${provider} should reject tampered body`);

      const wrongSecret = verifyWebhookSignature(body, headers, provider, "wrong", { nowUnix });
      assert.equal(wrongSecret.valid, false, `${provider} should reject wrong secret`);
    }

    const stripeHeaders = signWebhookPayload(body, "stripe", secret, nowUnix - 1000);
    const expired = verifyWebhookSignature(body, stripeHeaders, "stripe", secret, {
      nowUnix,
      toleranceSeconds: 300,
    });
    assert.equal(expired.valid, false);
    assert.match(expired.reason, /tolerance/);
  });
});

describe("signhook HTTP server and localhost replay", () => {
  it("captures incoming webhooks, verifies signatures, and re-signs edited payloads on replay", async () => {
    const receivedByApp: Array<{ rawBody: string; headers: Record<string, string> }> = [];
    const receiverServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers[k] = v;
        }
        receivedByApp.push({ rawBody, headers });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ received: true }));
      });
    });

    await new Promise<void>((resolve) => receiverServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => receiverServer.close(() => resolve())));
    const receiverAddr = receiverServer.address() as { port: number };
    const receiverUrl = `http://127.0.0.1:${receiverAddr.port}/api/webhooks`;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "signhook-test-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const storeFile = path.join(tmpDir, "events.json");

    const { server } = createSignhookServer({
      port: 0,
      targetUrl: receiverUrl,
      storeFile,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    const workbenchAddr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${workbenchAddr.port}`;

    // 1. Workbench UI loads
    const uiRes = await fetch(`${baseUrl}/`);
    assert.equal(uiRes.status, 200);
    assert.match(await uiRes.text(), /SignHook/);

    // 2. Capture an incoming GitHub webhook
    const ghBody = JSON.stringify({ action: "opened", number: 7 });
    const ghSecret = "gh_secret_123";
    const ghHeaders = signWebhookPayload(ghBody, "github", ghSecret);
    const ingestRes = await fetch(`${baseUrl}/in/github-demo`, {
      method: "POST",
      headers: { "content-type": "application/json", ...ghHeaders },
      body: ghBody,
    });
    assert.equal(ingestRes.status, 202);
    const ingestData = (await ingestRes.json()) as { eventId: string; channel: string };
    assert.equal(ingestData.channel, "github-demo");

    // 3. Verify signature via API
    const verifyOk = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId: ingestData.eventId, provider: "github", secret: ghSecret }),
    }).then((r) => r.json() as Promise<{ valid: boolean }>);
    assert.equal(verifyOk.valid, true);

    // 4. Edit payload and Re-sign & Replay as Stripe webhook to receiverUrl
    const editedBody = JSON.stringify({ id: "evt_edited", type: "invoice.paid" });
    const stripeSecret = "whsec_replay_secret";
    const replayRes = await fetch(`${baseUrl}/api/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        eventId: ingestData.eventId,
        targetUrl: receiverUrl,
        provider: "stripe",
        secret: stripeSecret,
        rawBody: editedBody,
      }),
    });
    assert.equal(replayRes.status, 200);
    const { attempt } = (await replayRes.json()) as { attempt: { statusCode: number; signed: boolean } };
    assert.equal(attempt.statusCode, 200);
    assert.equal(attempt.signed, true);

    // Receiver verified the fresh signature over exact rawBody
    assert.equal(receivedByApp.length, 1);
    assert.equal(receivedByApp[0].rawBody, editedBody);
    const verifiedAtReceiver = verifyWebhookSignature(
      receivedByApp[0].rawBody,
      receivedByApp[0].headers,
      "stripe",
      stripeSecret,
    );
    assert.equal(verifiedAtReceiver.valid, true);

    // Persisted cleanly to disk
    assert.equal(fs.existsSync(storeFile), true);
  });

  it("supports CLI sign and verify commands cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "signhook-cli-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const payloadFile = path.join(tmpDir, "event.json");
    const raw = JSON.stringify({ hello: "world" });
    fs.writeFileSync(payloadFile, raw, "utf8");

    assert.equal(runCli(["sign", "--provider", "github", "--secret", "sec123", "--file", payloadFile]), 0);
    const sig = signWebhookPayload(raw, "github", "sec123")["X-Hub-Signature-256"];
    assert.equal(runCli(["verify", "--provider", "github", "--secret", "sec123", "--header", sig, "--file", payloadFile]), 0);
  });
});

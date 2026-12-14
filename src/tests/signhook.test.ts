import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  createSignhookServer,
  detectWebhookProvider,
  PLAN_LIMITS,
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

    for (const provider of [
      "stripe",
      "razorpay",
      "github",
      "shopify",
      "slack",
      "linear",
      "svix",
      "hmac-sha256",
    ] as const) {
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

    const svixSecret = `whsec_${Buffer.from("svix_raw_key_32bytes_padding_123").toString("base64")}`;
    const svixHeaders = signWebhookPayload(body, "svix", svixSecret, nowUnix, { svixId: "msg_custom_1" });
    assert.equal(detectWebhookProvider(svixHeaders), "svix");
    assert.equal(verifyWebhookSignature(body, svixHeaders, "svix", svixSecret, { nowUnix }).valid, true);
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

    const uiRes = await fetch(`${baseUrl}/`);
    assert.equal(uiRes.status, 200);
    assert.match(await uiRes.text(), /SignHook/);

    const pricingRes = await fetch(`${baseUrl}/pricing`);
    assert.equal(pricingRes.status, 200);
    assert.match(await pricingRes.text(), /Indie Pro/);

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

    const verifyOk = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId: ingestData.eventId, provider: "github", secret: ghSecret }),
    }).then((r) => r.json() as Promise<{ valid: boolean }>);
    assert.equal(verifyOk.valid, true);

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
    const { attempt } = (await replayRes.json()) as {
      attempt: { statusCode: number; signed: boolean; attemptsUsed: number };
    };
    assert.equal(attempt.statusCode, 200);
    assert.equal(attempt.signed, true);
    assert.equal(attempt.attemptsUsed, 1);

    assert.equal(receivedByApp.length, 1);
    assert.equal(receivedByApp[0].rawBody, editedBody);
    const verifiedAtReceiver = verifyWebhookSignature(
      receivedByApp[0].rawBody,
      receivedByApp[0].headers,
      "stripe",
      stripeSecret,
    );
    assert.equal(verifiedAtReceiver.valid, true);
    assert.equal(fs.existsSync(storeFile), true);
  });

  it("supports Cloud mode quotas, Stripe billing upgrades, automatic retries, and failure alerts", async () => {
    let targetCalls = 0;
    const alertsReceived: Array<{ text: string; channel: string }> = [];

    const mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/alert") {
          alertsReceived.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          res.writeHead(200);
          res.end("ok");
          return;
        }
        targetCalls += 1;
        if (req.url === "/flaky" && targetCalls < 3) {
          res.writeHead(503);
          res.end("temporary outage");
          return;
        }
        if (req.url === "/down") {
          res.writeHead(500);
          res.end("fatal error");
          return;
        }
        res.writeHead(200);
        res.end("recovered");
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => mockServer.close(() => resolve())));
    const mockPort = (mockServer.address() as { port: number }).port;

    const billingSecret = "whsec_billing_test";
    const { server, tenantStore } = createSignhookServer({
      port: 0,
      cloudMode: true,
      billingSecret,
      retryDelayMs: 5,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    // Quota limit reached on free plan
    const ws = tenantStore.getOrCreate("acme");
    ws.ingestCount = PLAN_LIMITS.free.monthlyIngests;
    const blockedRes = await fetch(`${baseUrl}/in/acme`, { method: "POST", body: "{}" });
    assert.equal(blockedRes.status, 429);

    // Reject forged billing webhook
    const upgradeBody = JSON.stringify({
      type: "checkout.session.completed",
      data: { object: { customer: "cus_123", customer_email: "cto@acme.dev", metadata: { channel: "acme", plan: "pro" } } },
    });
    const invalidBilling = await fetch(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "Stripe-Signature": "t=1,v1=deadbeef" },
      body: upgradeBody,
    });
    assert.equal(invalidBilling.status, 401);

    // Accept valid Stripe billing webhook and unlock Pro plan
    const validSig = signWebhookPayload(upgradeBody, "stripe", billingSecret);
    const validBilling = await fetch(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", ...validSig },
      body: upgradeBody,
    });
    assert.equal(validBilling.status, 200);
    assert.equal(tenantStore.getOrCreate("acme").plan, "pro");

    // Ingest now succeeds on Pro
    const okIngest = await fetch(`${baseUrl}/in/acme`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ping: true }),
    });
    assert.equal(okIngest.status, 202);
    const { eventId } = (await okIngest.json()) as { eventId: string };

    // Configure Pro failure alert URL
    const alertSave = await fetch(`${baseUrl}/api/tenants/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel: "acme", alertWebhookUrl: `http://127.0.0.1:${mockPort}/alert` }),
    });
    assert.equal(alertSave.status, 200);

    // Automatic retry recovers on 3rd attempt
    const flakyRes = await fetch(`${baseUrl}/api/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId, targetUrl: `http://127.0.0.1:${mockPort}/flaky` }),
    });
    const flakyData = (await flakyRes.json()) as { attempt: { statusCode: number; attemptsUsed: number } };
    assert.equal(flakyData.attempt.statusCode, 200);
    assert.equal(flakyData.attempt.attemptsUsed, 3);
    assert.equal(alertsReceived.length, 0);

    // Persistent 500 triggers Slack/Discord alert webhook
    const downRes = await fetch(`${baseUrl}/api/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId, targetUrl: `http://127.0.0.1:${mockPort}/down`, maxRetries: 1 }),
    });
    const downData = (await downRes.json()) as { attempt: { statusCode: number; attemptsUsed: number } };
    assert.equal(downData.attempt.statusCode, 500);
    assert.equal(downData.attempt.attemptsUsed, 2);
    assert.equal(alertsReceived.length, 1);
    assert.equal(alertsReceived[0].channel, "acme");

    // Subscription deletion downgrades back to free
    const cancelBody = JSON.stringify({
      type: "customer.subscription.deleted",
      data: { object: { metadata: { channel: "acme" } } },
    });
    const cancelSig = signWebhookPayload(cancelBody, "stripe", billingSecret);
    const cancelRes = await fetch(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", ...cancelSig },
      body: cancelBody,
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(tenantStore.getOrCreate("acme").plan, "free");

    // Razorpay billing webhook upgrades channel cleanly
    const rzpBody = JSON.stringify({
      event: "subscription.activated",
      payload: { subscription: { entity: { id: "sub_rzp_1", notes: { channel: "india-saas", plan: "team" } } } },
    });
    const rzpHeaders = signWebhookPayload(rzpBody, "razorpay", billingSecret);
    const rzpRes = await fetch(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", ...rzpHeaders },
      body: rzpBody,
    });
    assert.equal(rzpRes.status, 200);
    assert.equal(tenantStore.getOrCreate("india-saas").plan, "team");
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

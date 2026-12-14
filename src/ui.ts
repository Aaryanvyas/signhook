import type { WebhookPreset } from "./presets.js";
import type { TenantWorkspace, WebhookProvider } from "./types.js";

export function renderWorkbenchHtml(options: {
  port: number;
  defaultTarget: string;
  presets: WebhookPreset[];
  providers: readonly WebhookProvider[];
  cloudMode: boolean;
  planLabel: string;
}): string {
  const initialConfig = JSON.stringify({
    port: options.port,
    defaultTarget: options.defaultTarget,
    cloudMode: options.cloudMode,
    planLabel: options.planLabel,
    providers: options.providers,
    presets: options.presets.map((p) => ({ id: p.id, label: p.label, provider: p.provider })),
  }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SignHook — Webhook Inspector, Re-Signer & Local Replay</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0d14;
      --panel: #131724;
      --panel-alt: #1a2033;
      --border: #283047;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent-soft: rgba(56, 189, 248, 0.14);
      --ok: #34d399;
      --err: #fb7185;
      --warn: #fbbf24;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 20px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 1.05rem; }
    .pill {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.78rem;
      padding: 4px 8px;
      border-radius: 6px;
      background: var(--accent-soft);
      color: var(--accent);
      border: 1px solid rgba(56,189,248,0.28);
    }
    .nav-link {
      text-decoration: none;
      font-size: 0.82rem;
      font-weight: 600;
      color: #a5b4fc;
      border: 1px solid #312e81;
      background: rgba(79, 70, 229, 0.16);
      padding: 5px 10px;
      border-radius: 7px;
    }
    .nav-link:hover { background: rgba(79, 70, 229, 0.28); }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input, select, textarea, button {
      font: inherit;
      color: var(--text);
      background: var(--panel-alt);
      border: 1px solid var(--border);
      border-radius: 7px;
      padding: 7px 10px;
    }
    button { cursor: pointer; font-weight: 500; transition: background 0.15s; }
    button:hover { background: #232b44; }
    button.primary { background: #0284c7; border-color: #0ea5e9; color: #fff; }
    button.primary:hover { background: #0369a1; }
    button.danger { color: var(--err); }
    main {
      display: grid;
      grid-template-columns: 320px 1fr;
      min-height: calc(100vh - 64px);
    }
    @media (max-width: 860px) {
      main { grid-template-columns: 1fr; }
    }
    aside {
      border-right: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      flex-direction: column;
    }
    .aside-head {
      padding: 12px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .event-list { overflow-y: auto; flex: 1; }
    .event-item {
      width: 100%;
      text-align: left;
      background: transparent;
      border: none;
      border-bottom: 1px solid var(--border);
      border-radius: 0;
      padding: 12px 14px;
      display: block;
    }
    .event-item:hover { background: var(--panel-alt); }
    .event-item.active { background: var(--accent-soft); border-left: 3px solid var(--accent); }
    .event-top { display: flex; justify-content: space-between; font-size: 0.82rem; font-weight: 600; }
    .event-meta { font-size: 0.76rem; color: var(--muted); margin-top: 3px; font-family: ui-monospace, monospace; }
    .workspace { padding: 18px 22px; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .card h2 { margin: 0 0 10px; font-size: 0.92rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
    textarea.payload {
      width: 100%;
      min-height: 210px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.82rem;
      resize: vertical;
    }
    pre {
      margin: 0;
      padding: 10px 12px;
      background: #080a10;
      border: 1px solid var(--border);
      border-radius: 7px;
      overflow-x: auto;
      font-family: ui-monospace, monospace;
      font-size: 0.8rem;
      max-height: 220px;
    }
    .status-ok { color: var(--ok); font-weight: 600; }
    .status-err { color: var(--err); font-weight: 600; }
    .muted { color: var(--muted); font-size: 0.85rem; }
    .replay-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 7px;
      margin-top: 8px;
      background: var(--panel-alt);
      font-size: 0.82rem;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>SignHook</span>
      <span class="pill" id="ingestUrl"></span>
      <button type="button" id="copyIngest">Copy URL</button>
      <a class="nav-link" href="/pricing" id="planLink"></a>
    </div>
    <div class="toolbar">
      <select id="presetSelect" aria-label="Synthetic webhook preset"></select>
      <button type="button" class="primary" id="sendPresetBtn">Send Test Event</button>
      <button type="button" id="refreshBtn">Refresh</button>
      <button type="button" class="danger" id="clearBtn">Clear</button>
    </div>
  </header>

  <main>
    <aside>
      <div class="aside-head">
        <span>Captured Events (<span id="eventCount">0</span>)</span>
        <span>Newest first</span>
      </div>
      <div class="event-list" id="eventList"></div>
    </aside>

    <section class="workspace" id="workspace">
      <div class="card">
        <h2>Ready to Capture &amp; Replay</h2>
        <p class="muted">
          Point Stripe CLI, GitHub Webhooks, or any HTTP POST request to the ingest URL above,
          or click <strong>Send Test Event</strong> to inject a realistic signed payload right now.
        </p>
      </div>
    </section>
  </main>

  <script>
    const BOOT = ${initialConfig};
    const ingestEndpoint = window.location.origin + "/in/default";
    document.getElementById("ingestUrl").textContent = "POST " + ingestEndpoint;
    document.getElementById("planLink").textContent = "Cloud & Pro (" + BOOT.planLabel + ")";

    const presetSelect = document.getElementById("presetSelect");
    BOOT.presets.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.label;
      presetSelect.appendChild(opt);
    });

    let events = [];
    let selectedId = null;

    function createEl(tag, attrs, text) {
      const el = document.createElement(tag);
      if (attrs) Object.entries(attrs).forEach(([k, v]) => {
        if (k === "className") el.className = v;
        else el.setAttribute(k, v);
      });
      if (text !== undefined) el.textContent = text;
      return el;
    }

    async function loadEvents() {
      const res = await fetch("/api/events");
      const data = await res.json();
      events = data.events || [];
      if (!selectedId && events.length > 0) selectedId = events[0].id;
      if (selectedId && !events.some((e) => e.id === selectedId)) {
        selectedId = events[0] ? events[0].id : null;
      }
      renderList();
      renderDetail();
    }

    function renderList() {
      const list = document.getElementById("eventList");
      document.getElementById("eventCount").textContent = String(events.length);
      list.replaceChildren();
      if (events.length === 0) {
        list.appendChild(createEl("div", { className: "muted", style: "padding:14px;" }, "No captured webhooks yet."));
        return;
      }
      events.forEach((ev) => {
        const btn = createEl("button", {
          type: "button",
          className: "event-item" + (ev.id === selectedId ? " active" : ""),
        });
        const top = createEl("div", { className: "event-top" });
        top.appendChild(createEl("span", null, ev.method + " " + ev.path));
        top.appendChild(createEl("span", { className: "pill" }, ev.detectedProvider));
        const meta = createEl("div", { className: "event-meta" }, new Date(ev.receivedAt).toLocaleTimeString() + " • " + ev.id);
        btn.appendChild(top);
        btn.appendChild(meta);
        btn.addEventListener("click", () => {
          selectedId = ev.id;
          renderList();
          renderDetail();
        });
        list.appendChild(btn);
      });
    }

    function renderDetail() {
      const ws = document.getElementById("workspace");
      const ev = events.find((item) => item.id === selectedId);
      ws.replaceChildren();
      if (!ev) {
        const empty = createEl("div", { className: "card" });
        empty.appendChild(createEl("h2", null, "No Event Selected"));
        empty.appendChild(createEl("p", { className: "muted" }, "Send a preset event or POST to " + ingestEndpoint));
        ws.appendChild(empty);
        return;
      }

      const replayCard = createEl("div", { className: "card" });
      replayCard.appendChild(createEl("h2", null, "Sign Verification & Localhost Replay"));

      const controls = createEl("div", { className: "grid-2" });
      const targetInput = createEl("input", { type: "text", id: "targetUrl", value: BOOT.defaultTarget, placeholder: "http://localhost:3000/api/webhook" });
      const providerSelect = createEl("select", { id: "providerSelect" });
      BOOT.providers.forEach((p) => {
        const opt = createEl("option", { value: p }, p);
        if (p === ev.detectedProvider) opt.selected = true;
        providerSelect.appendChild(opt);
      });
      const secretInput = createEl("input", { type: "text", id: "secretInput", value: "whsec_signhook_demo", placeholder: "Webhook signing secret" });
      controls.appendChild(targetInput);
      controls.appendChild(providerSelect);
      controls.appendChild(secretInput);
      replayCard.appendChild(controls);

      const actionRow = createEl("div", { className: "toolbar", style: "margin-top:10px;" });
      const verifyBtn = createEl("button", { type: "button" }, "Verify Incoming Signature");
      const replayBtn = createEl("button", { type: "button", className: "primary" }, "Re-sign & Replay");
      const copyCurlBtn = createEl("button", { type: "button" }, "Copy Signed curl");
      const verifyStatus = createEl("span", { className: "muted" }, "");

      verifyBtn.addEventListener("click", async () => {
        const res = await fetch("/api/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ eventId: ev.id, provider: providerSelect.value, secret: secretInput.value }),
        });
        const result = await res.json();
        verifyStatus.className = result.valid ? "status-ok" : "status-err";
        verifyStatus.textContent = (result.valid ? "✓ " : "✕ ") + result.reason;
      });

      replayBtn.addEventListener("click", async () => {
        const editedBody = document.getElementById("payloadEditor").value;
        verifyStatus.className = "muted";
        verifyStatus.textContent = "Replaying...";
        const res = await fetch("/api/replay", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            eventId: ev.id,
            targetUrl: targetInput.value,
            provider: providerSelect.value,
            secret: secretInput.value,
            rawBody: editedBody,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          verifyStatus.className = "status-err";
          verifyStatus.textContent = data.error || "Replay failed";
          return;
        }
        await loadEvents();
      });

      copyCurlBtn.addEventListener("click", async () => {
        const editedBody = document.getElementById("payloadEditor").value;
        const cmd = "curl -X POST " + JSON.stringify(targetInput.value) + " -H 'Content-Type: application/json' -d " + JSON.stringify(editedBody);
        await navigator.clipboard.writeText(cmd);
        verifyStatus.className = "status-ok";
        verifyStatus.textContent = "Copied curl command.";
      });

      actionRow.appendChild(verifyBtn);
      actionRow.appendChild(replayBtn);
      actionRow.appendChild(copyCurlBtn);
      actionRow.appendChild(verifyStatus);
      replayCard.appendChild(actionRow);
      ws.appendChild(replayCard);

      const bodyCard = createEl("div", { className: "card" });
      bodyCard.appendChild(createEl("h2", null, "Payload (Editable before Replay)"));
      let pretty = ev.rawBody;
      try { pretty = JSON.stringify(JSON.parse(ev.rawBody), null, 2); } catch {}
      const editor = createEl("textarea", { className: "payload", id: "payloadEditor" });
      editor.value = pretty;
      bodyCard.appendChild(editor);
      ws.appendChild(bodyCard);

      const headersCard = createEl("div", { className: "card" });
      headersCard.appendChild(createEl("h2", null, "Captured Headers"));
      headersCard.appendChild(createEl("pre", null, JSON.stringify(ev.headers, null, 2)));
      ws.appendChild(headersCard);

      const historyCard = createEl("div", { className: "card" });
      historyCard.appendChild(createEl("h2", null, "Replay History (" + ev.replays.length + ")"));
      if (ev.replays.length === 0) {
        historyCard.appendChild(createEl("p", { className: "muted" }, "No replays yet for this event."));
      } else {
        ev.replays.forEach((r) => {
          const row = createEl("div", { className: "replay-row" });
          const left = createEl("span", { className: r.statusCode && r.statusCode < 400 ? "status-ok" : "status-err" },
            (r.statusCode !== null ? "HTTP " + r.statusCode : "ERROR") + " -> " + r.targetUrl);
          const right = createEl("span", { className: "muted" },
            r.durationMs + "ms • " + r.attemptsUsed + " attempt(s) • " + (r.signed ? "re-signed (" + r.provider + ")" : "unsigned"));
          row.appendChild(left);
          row.appendChild(right);
          historyCard.appendChild(row);
          if (r.responseBody || r.error) {
            historyCard.appendChild(createEl("pre", { style: "margin-top:6px;" }, r.error || r.responseBody));
          }
        });
      }
      ws.appendChild(historyCard);
    }

    document.getElementById("copyIngest").addEventListener("click", async () => {
      await navigator.clipboard.writeText(ingestEndpoint);
    });
    document.getElementById("refreshBtn").addEventListener("click", loadEvents);
    document.getElementById("clearBtn").addEventListener("click", async () => {
      await fetch("/api/events", { method: "DELETE" });
      selectedId = null;
      await loadEvents();
    });
    document.getElementById("sendPresetBtn").addEventListener("click", async () => {
      const res = await fetch("/api/presets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ presetId: presetSelect.value, secret: "whsec_signhook_demo" }),
      });
      const data = await res.json();
      if (data.event) selectedId = data.event.id;
      await loadEvents();
    });

    loadEvents();
  </script>
</body>
</html>`;
}

export function renderPricingHtml(options: {
  workspace: TenantWorkspace;
  cloudMode: boolean;
  proCheckoutUrl: string;
  teamCheckoutUrl: string;
}): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SignHook Cloud &amp; Pricing</title>
  <style>
    :root { color-scheme: dark; --bg:#0b0d14; --panel:#131724; --border:#283047; --text:#e2e8f0; --muted:#94a3b8; --accent:#38bdf8; --ok:#34d399; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); line-height:1.55; }
    .wrap { max-width: 960px; margin: 0 auto; padding: 28px 20px 60px; }
    .top { display:flex; justify-content:space-between; align-items:center; margin-bottom:26px; }
    .back { color:var(--accent); text-decoration:none; font-weight:600; }
    h1 { margin: 0 0 8px; font-size: 1.9rem; }
    .muted { color: var(--muted); }
    .tiers { display:grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap:16px; margin-top:24px; }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:20px; display:flex; flex-direction:column; gap:10px; }
    .card.featured { border-color: var(--accent); }
    .price { font-size: 2rem; font-weight: 800; }
    .price span { font-size: 0.9rem; font-weight: 500; color: var(--muted); }
    ul { margin: 6px 0; padding-left: 18px; color: var(--muted); }
    li { margin-bottom: 6px; }
    a.btn, button.btn {
      display:inline-block; text-align:center; padding:9px 14px; border-radius:8px; font-weight:600;
      text-decoration:none; background:#0284c7; color:#fff; border:none; cursor:pointer; margin-top:auto;
    }
    a.btn.alt { background:#1e293b; color:var(--text); border:1px solid var(--border); }
    .box { margin-top:26px; background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:18px; }
    input { width:100%; padding:8px 10px; background:#0b0d14; border:1px solid var(--border); color:var(--text); border-radius:7px; margin:8px 0; font-family:ui-monospace, monospace; }
    code { font-family:ui-monospace, monospace; background:#0b0d14; padding:2px 6px; border-radius:5px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <strong>SignHook Cloud &amp; Open Core</strong>
      <a class="back" href="/">← Back to Workbench</a>
    </div>
    <h1>Local Dev Is Free. Cloud Relay &amp; Team Alerts Scale With You.</h1>
    <p class="muted">
      Active channel: <code>${esc(options.workspace.channel)}</code> •
      Plan: <code>${esc(options.workspace.plan.toUpperCase())}</code> •
      Usage: <code>${options.workspace.ingestCount}</code> ingests / <code>${options.workspace.replayCount}</code> replays
      (${options.cloudMode ? "Cloud quota mode active" : "Local unlimited MIT mode"})
    </p>

    <div class="tiers">
      <div class="card">
        <h3>Open Source / Hobby</h3>
        <div class="price">$0 <span>/ forever</span></div>
        <ul>
          <li>Full local MIT CLI &amp; Workbench UI</li>
          <li>Stripe, GitHub, Shopify &amp; HMAC signing</li>
          <li>Up to 500 monthly ingests in Cloud mode</li>
        </ul>
        <a class="btn alt" href="/">Run Locally</a>
      </div>

      <div class="card featured">
        <h3>Indie Pro</h3>
        <div class="price">$9 <span>/ month</span></div>
        <ul>
          <li>Permanent public HTTPS ingest endpoint</li>
          <li>25,000 monthly webhooks &amp; 10,000 replays</li>
          <li>Automatic exponential retries (up to 3x)</li>
          <li>Slack &amp; Discord 5xx failure alerts</li>
        </ul>
        <a class="btn" href="${esc(options.proCheckoutUrl)}">Upgrade to Pro</a>
      </div>

      <div class="card">
        <h3>Team</h3>
        <div class="price">$29 <span>/ month</span></div>
        <ul>
          <li>250,000 monthly webhooks &amp; 100,000 replays</li>
          <li>Up to 5x automatic delivery retries</li>
          <li>Shared channel vaults &amp; webhook alerts</li>
        </ul>
        <a class="btn" href="${esc(options.teamCheckoutUrl)}">Upgrade to Team</a>
      </div>
    </div>

    <div class="box">
      <h3>Failure Alert Webhook (Pro / Team)</h3>
      <p class="muted">Receive a Slack or Discord JSON notification whenever a replayed webhook returns HTTP 5xx or fails delivery.</p>
      <input type="url" id="alertUrl" value="${esc(options.workspace.alertWebhookUrl ?? "")}" placeholder="https://hooks.slack.com/services/... or Discord webhook URL" />
      <button type="button" class="btn" id="saveAlert">Save Alert Webhook</button>
      <span id="saveMsg" class="muted" style="margin-left:10px;"></span>
    </div>
  </div>
  <script>
    document.getElementById("saveAlert").addEventListener("click", async () => {
      const msg = document.getElementById("saveMsg");
      const res = await fetch("/api/tenants/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ alertWebhookUrl: document.getElementById("alertUrl").value }),
      });
      const data = await res.json();
      msg.textContent = res.ok ? "Saved alert webhook for channel '" + data.workspace.channel + "'." : (data.error || "Save failed");
    });
  </script>
</body>
</html>`;
}

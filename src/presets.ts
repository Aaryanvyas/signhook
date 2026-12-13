import type { WebhookProvider } from "./types.js";

export interface WebhookPreset {
  id: string;
  label: string;
  provider: WebhookProvider;
  extraHeaders: Record<string, string>;
  payload: Record<string, unknown>;
}

export const WEBHOOK_PRESETS: WebhookPreset[] = [
  {
    id: "stripe-checkout",
    label: "Stripe: checkout.session.completed",
    provider: "stripe",
    extraHeaders: { "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)" },
    payload: {
      id: "evt_signhook_demo_checkout",
      object: "event",
      api_version: "2024-06-20",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_demo_123",
          amount_total: 2900,
          currency: "usd",
          customer_email: "founder@example.com",
          payment_status: "paid",
          mode: "subscription",
        },
      },
    },
  },
  {
    id: "stripe-invoice-failed",
    label: "Stripe: invoice.payment_failed",
    provider: "stripe",
    extraHeaders: { "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)" },
    payload: {
      id: "evt_signhook_demo_invoice_failed",
      object: "event",
      type: "invoice.payment_failed",
      data: {
        object: {
          id: "in_test_demo_456",
          customer: "cus_demo_789",
          amount_due: 2900,
          currency: "usd",
          attempt_count: 2,
          next_payment_attempt: 1797200000,
        },
      },
    },
  },
  {
    id: "github-pr",
    label: "GitHub: pull_request.opened",
    provider: "github",
    extraHeaders: {
      "x-github-event": "pull_request",
      "x-github-delivery": "a1b2c3d4-0000-4000-8000-signhookdemo",
      "user-agent": "GitHub-Hookshot/signhook",
    },
    payload: {
      action: "opened",
      number: 42,
      pull_request: {
        id: 10042,
        title: "feat: support webhook signature rotation",
        user: { login: "contributor" },
      },
      repository: { full_name: "acme/web-app" },
    },
  },
  {
    id: "shopify-order",
    label: "Shopify: orders/create",
    provider: "shopify",
    extraHeaders: {
      "x-shopify-topic": "orders/create",
      "x-shopify-shop-domain": "demo-store.myshopify.com",
    },
    payload: {
      id: 987654321,
      email: "buyer@example.com",
      total_price: "49.00",
      currency: "USD",
      financial_status: "paid",
    },
  },
];

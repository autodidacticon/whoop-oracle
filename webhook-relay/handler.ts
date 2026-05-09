/**
 * WHOOP Webhook Relay Handler
 *
 * Receives WHOOP sleep.updated webhooks, validates the signature,
 * and stores the new sleep UUID for the Chainlink Automation upkeep.
 *
 * Deploy as: AWS Lambda, Cloudflare Worker, or Vercel Edge Function.
 */

import * as crypto from "crypto";

interface WhoopWebhookPayload {
  type: string;
  user_id: number;
  id: string; // sleep UUID
  timestamp: string;
}

interface WebhookResponse {
  statusCode: number;
  body: string;
}

// In production, use a proper store (DynamoDB, KV, etc.)
let latestSleepUuid: string | null = null;

function validateSignature(body: string, signature: string, secret: string): boolean {
  const hmac = crypto.createHmac("sha256", secret);
  hmac.update(body);
  const expected = hmac.digest("hex");
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export async function handler(event: {
  body: string;
  headers: Record<string, string>;
}): Promise<WebhookResponse> {
  const webhookSecret = process.env.WEBHOOK_SECRET;
  if (!webhookSecret) {
    return { statusCode: 500, body: "WEBHOOK_SECRET not configured" };
  }

  // Validate WHOOP HMAC signature
  const signature = event.headers["x-whoop-signature"] || event.headers["X-Whoop-Signature"];
  if (!signature || !validateSignature(event.body, signature, webhookSecret)) {
    return { statusCode: 401, body: "Invalid signature" };
  }

  const payload: WhoopWebhookPayload = JSON.parse(event.body);

  if (payload.type !== "sleep.updated") {
    return { statusCode: 200, body: "Ignored: not a sleep.updated event" };
  }

  latestSleepUuid = payload.id;
  console.log(`New sleep UUID: ${latestSleepUuid} at ${payload.timestamp}`);

  return { statusCode: 200, body: "OK" };
}

/** Called by Chainlink Automation checkUpkeep to see if new data is ready */
export function getLatestSleepUuid(): string | null {
  return latestSleepUuid;
}

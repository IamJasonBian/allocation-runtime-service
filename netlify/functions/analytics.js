/**
 * POST /api/analytics
 *
 * Accepts one or more analytics events and forwards them to Kafka via
 * Upstash Kafka's REST API (HTTP-based, no persistent TCP — compatible
 * with serverless functions).
 *
 * Expected body (single event or batch array):
 *   { event: "page_view", properties: { url: "...", ... }, ts?: number }
 *   [ { event: "...", ... }, ... ]
 *
 * Required env vars:
 *   UPSTASH_KAFKA_REST_URL      — e.g. https://<id>.upstash.io
 *   UPSTASH_KAFKA_REST_USERNAME — Upstash REST username
 *   UPSTASH_KAFKA_REST_PASSWORD — Upstash REST password
 *   KAFKA_TOPIC                 — topic name, defaults to "analytics"
 */

const { json, error, options } = require("./helpers");

const TOPIC = process.env.KAFKA_TOPIC || "analytics";

async function publishToKafka(messages) {
  const url = process.env.UPSTASH_KAFKA_REST_URL;
  const user = process.env.UPSTASH_KAFKA_REST_USERNAME;
  const pass = process.env.UPSTASH_KAFKA_REST_PASSWORD;

  if (!url || !user || !pass) {
    throw new Error("Kafka env vars not configured (UPSTASH_KAFKA_REST_URL, _USERNAME, _PASSWORD)");
  }

  // Upstash REST produce endpoint: POST /produce/:topic
  const resp = await fetch(`${url}/produce/${TOPIC}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`,
    },
    body: JSON.stringify(messages),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Kafka produce failed (${resp.status}): ${text}`);
  }

  return resp.json();
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return options();
  if (event.httpMethod !== "POST") return error("Method not allowed", 405);

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return error("Invalid JSON body", 400);
  }

  // Normalise to array of events
  const events = Array.isArray(body) ? body : [body];

  if (!events.length) return error("No events provided", 400);

  // Validate each event has a name
  for (const e of events) {
    if (!e.event || typeof e.event !== "string") {
      return error('Each event must have a string "event" field', 400);
    }
  }

  // Enrich with server-side timestamp and source IP
  const now = Date.now();
  const sourceIp = event.headers?.["x-forwarded-for"]?.split(",")[0]?.trim() || null;

  const messages = events.map((e) => ({
    value: JSON.stringify({
      ...e,
      ts: e.ts || now,
      received_at: now,
      source_ip: sourceIp,
    }),
    // Use event name as Kafka message key for partition locality
    key: e.event,
  }));

  try {
    const result = await publishToKafka(messages);
    return json({ ok: true, published: messages.length, kafka: result });
  } catch (err) {
    console.error("Kafka publish error:", err.message);
    return error(`Failed to publish events: ${err.message}`, 502);
  }
};

import Anthropic from "@anthropic-ai/sdk";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { timingSafeEqual } from "node:crypto";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment

// The Vercel Marketplace integration sets KV_REST_API_URL and KV_REST_API_TOKEN.
// The UPSTASH_REDIS_REST_* names are used as a fallback.
const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

// 10 requests per minute for each visitor (counted by IP address)
const perVisitor = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(10, "1 m"),
  prefix: "rl:visitor",
});

// 200 requests per day in total, across everyone. Change the number to suit your budget.
const daily = new Ratelimit({
  redis,
  limiter: Ratelimit.fixedWindow(200, "1 d"),
  prefix: "rl:daily",
});

const SYSTEM_PROMPT =
  "You explain AI concepts in plain English for beginners. " +
  "Keep answers under about 150 words and use a simple example when it helps. " +
  "If a question is not about AI or technology, say that you are built to explain AI ideas and invite an AI question.";

function codeMatches(given) {
  const expected = process.env.ACCESS_CODE;
  // If ACCESS_CODE is missing from the environment, nobody gets in.
  if (!expected || typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST only" });
  }

  try {
    // 1. Per-visitor rate limit first, so guessing the access code is also limited
    const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
    const visitor = await perVisitor.limit(ip);
    if (!visitor.success) {
      return res.status(429).json({ error: "Too many requests. Wait a minute." });
    }

    // 2. Shared passcode
    if (!codeMatches(req.headers["x-access-code"])) {
      return res.status(401).json({ error: "Wrong access code." });
    }

    // 3. Daily cap across everyone
    const today = await daily.limit("global");
    if (!today.success) {
      return res.status(429).json({ error: "The daily demo limit has been reached. Try again tomorrow." });
    }

    // 4. Validate and trim the conversation
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 100) {
      return res.status(400).json({ error: "Invalid messages." });
    }

    const clean = messages
      .slice(-6) // keep only the last few messages
      .map((m) => ({
        role: m && m.role === "assistant" ? "assistant" : "user",
        content: String((m && m.content) ?? "").trim().slice(0, 1000),
      }))
      .filter((m) => m.content);

    while (clean.length && clean[0].role !== "user") clean.shift();
    if (!clean.length || clean[clean.length - 1].role !== "user") {
      return res.status(400).json({ error: "Invalid messages." });
    }

    // 5. Model, prompt and token limit are fixed on the server
    const response = await client.messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 400,
      system: SYSTEM_PROMPT,
      messages: clean,
    });
    console.log("Token usage:", response.usage);
    const text = response.content.find((b) => b.type === "text")?.text ?? "";
    return res.status(200).json({ reply: text });
  } catch (err) {
    console.error(err); // log the error, never the user's messages
    return res.status(500).json({ error: "Something went wrong." });
  }
}

import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST only" });
  }

  // Simple shared passcode so only your friends can use it
  if (req.headers["x-access-code"] !== process.env.ACCESS_CODE) {
    return res.status(401).json({ error: "Wrong access code" });
  }

  const { messages } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 20) {
    return res.status(400).json({ error: "Invalid messages" });
  }

  // Keep only safe fields and cap the length of each message
  const clean = messages.map((m) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: String(m.content).slice(0, 2000),
  }));

  try {
    const response = await client.messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 500,
      system: "You are a friendly assistant who explains things simply.",
      messages: clean,
    });
    const text = response.content.find((b) => b.type === "text")?.text ?? "";
    res.status(200).json({ reply: text });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
  }
}
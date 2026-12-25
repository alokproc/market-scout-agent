// agent.js — the agent loop.
// The LLM is called repeatedly. Every call carries the whole conversation so far:
//   query -> LLM response -> tool call -> tool result -> LLM response -> ... -> final answer

import { runTool, describeTools } from "./tools.js";

const MAX_STEPS = 10;

function systemPrompt() {
  return `You are Market Scout, an agent that answers questions about crypto prices, currencies and math by using tools.
You cannot know live prices or do reliable arithmetic yourself, so you must use the tools for both.

Tools:
${describeTools()}

Work step by step. On every turn reply with ONE JSON object and nothing else, in one of these two shapes:

To call a tool:
{"thought": "<why this step is needed>", "tool": "<tool name>", "args": { ... }}

To finish:
{"thought": "<why the task is complete>", "final_answer": "<answer for the user, with the key numbers>"}

Rules:
- Call exactly one tool per turn, then wait for its result.
- Only use numbers that came from the user or from a tool result. Never invent a price or a rate.
- Use calculate for every calculation, even simple ones.
- If a tool returns an error, read the message, fix the arguments and try again, or explain the problem in final_answer.
- Today is ${new Date().toISOString().slice(0, 10)}.`;
}

async function callGemini({ apiKey, model, contents }) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt() }] },
      contents,
      generationConfig: { temperature: 0, responseMimeType: "application/json" },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Gemini API error (HTTP ${res.status}): ${data.error?.message || "unknown error"}`);
  }
  const text = (data.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
  if (!text) throw new Error(`Gemini returned no text (finish reason: ${data.candidates?.[0]?.finishReason || "unknown"}).`);
  return text;
}

function parseReply(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const obj = JSON.parse(cleaned);
  return Array.isArray(obj) ? obj[0] : obj;
}

// Runs the agent. onEvent receives every step so the UI can show the reasoning chain.
// Event types: query, llm, tool_call, tool_result, final, error.
async function runAgent({ query, apiKey, model, onEvent, llm = callGemini }) {
  const contents = [{ role: "user", parts: [{ text: query }] }];
  onEvent({ type: "query", text: query });

  for (let step = 1; step <= MAX_STEPS; step++) {
    const raw = await llm({ apiKey, model, contents });
    contents.push({ role: "model", parts: [{ text: raw }] });
    onEvent({ type: "llm", step, raw });

    let reply;
    try {
      reply = parseReply(raw);
    } catch {
      const msg = 'Your last reply was not valid JSON. Reply with one JSON object: {"thought", "tool", "args"} or {"thought", "final_answer"}.';
      contents.push({ role: "user", parts: [{ text: `TOOL_RESULT: ${JSON.stringify({ error: msg })}` }] });
      onEvent({ type: "tool_result", step, tool: "(parser)", result: { error: msg } });
      continue;
    }

    if (reply.final_answer !== undefined) {
      onEvent({ type: "final", step, thought: reply.thought, text: String(reply.final_answer) });
      return { answer: String(reply.final_answer), contents };
    }

    onEvent({ type: "tool_call", step, thought: reply.thought, tool: reply.tool, args: reply.args });
    const result = await runTool(reply.tool, reply.args ?? {});
    onEvent({ type: "tool_result", step, tool: reply.tool, result });
    contents.push({ role: "user", parts: [{ text: `TOOL_RESULT (${reply.tool}): ${JSON.stringify(result)}` }] });
  }

  const text = `Stopped after ${MAX_STEPS} steps without reaching a final answer.`;
  onEvent({ type: "error", text });
  return { answer: text, contents };
}

export { runAgent, systemPrompt, MAX_STEPS };

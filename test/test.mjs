// Offline-ish test: checks the math tool, tool error messages, live data tools,
// and the full agent loop driven by a scripted (fake) LLM.
import assert from "node:assert/strict";
import { runTool, evaluateExpression, describeTools } from "../tools.js";
import { runAgent } from "../agent.js";

// calculate
assert.equal(evaluateExpression("2 + 3 * 4"), 14);
assert.equal(evaluateExpression("-2 ^ 2"), -4);
assert.equal(evaluateExpression("2 ** 3 ** 2"), 512);
assert.equal(evaluateExpression("fib(10)"), 55);
assert.equal(evaluateExpression("round(avg(1, 2, 4), 2)"), 2.33);
const fibSum = evaluateExpression("sum(exp(fib(1)), exp(fib(2)), exp(fib(3)), exp(fib(4)), exp(fib(5)), exp(fib(6)))");
assert.ok(Math.abs(fibSum - (2 * Math.E + Math.exp(2) + Math.exp(3) + Math.exp(5) + Math.exp(8))) < 1e-9);

// error messages
for (const [name, args, pattern] of [
  ["calculate", { expression: "price * 2" }, /Unknown name "price"/],
  ["calculate", { expression: "1 / 0" }, /Division by zero/],
  ["calculate", { expression: "(1 + 2" }, /parentheses/],
  ["calculate", {}, /Missing required string argument "expression"/],
  ["nope", {}, /Unknown tool "nope"\. Available tools: calculate/],
  ["get_price_history", { coin: "bitcoin", days: 500 }, /between 2 and 90/],
  ["convert_currency", { amount: "abc", from: "USD", to: "INR" }, /must be a number/],
  ["create_price_alert", { coin: "bitcoin", direction: "up", threshold: 1 }, /"above" or "below"/],
  ["send_notification", { title: "a", message: "b" }, /not available/],
]) {
  const r = await runTool(name, args);
  assert.match(r.error ?? "", pattern, `${name}: ${JSON.stringify(r)}`);
}

// live tools
const live = {
  price: await runTool("get_crypto_price", { coin: "btc", currency: "usd" }),
  badCoin: await runTool("get_crypto_price", { coin: "notacoin123" }),
  history: await runTool("get_price_history", { coin: "ethereum", days: 3 }),
  fx: await runTool("convert_currency", { amount: 100, from: "usd", to: "inr" }),
  badFx: await runTool("convert_currency", { amount: 100, from: "USD", to: "ZZZ" }),
};
console.log(JSON.stringify(live, null, 1));
assert.ok(live.price.price > 0);
assert.match(live.badCoin.error, /Unknown coin/);
assert.ok(live.history.prices.length >= 3);
assert.ok(live.fx.converted > 0);
assert.match(live.badFx.error, /currency/i);

// agent loop with a scripted LLM
const script = [
  "not json at all",
  '{"thought":"need price","tool":"get_crypto_price","args":{"coin":"bitcoin"}}',
  '```json\n{"thought":"bad call","tool":"calculate","args":{"expression":"x*2"}}\n```',
  '{"thought":"fix","tool":"calculate","args":{"expression":"2*21"}}',
  '{"thought":"done","final_answer":"42"}',
];
const seen = [];
const events = [];
const out = await runAgent({
  query: "test",
  onEvent: (e) => events.push(e.type),
  llm: async ({ contents }) => { seen.push(contents.length); return script.shift(); },
});
assert.equal(out.answer, "42");
assert.deepEqual(seen, [1, 3, 5, 7, 9]); // every call carries the full history
assert.deepEqual(events, ["query", "llm", "tool_result", "llm", "tool_call", "tool_result", "llm", "tool_call", "tool_result", "llm", "tool_call", "tool_result", "llm", "final"]);
assert.ok(describeTools().includes("create_price_alert"));
console.log("ALL TESTS PASSED");

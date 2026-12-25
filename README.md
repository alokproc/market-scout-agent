# Market Scout Agent — an agentic AI Chrome plugin

EAG V4 · Session 3 assignment.

Market Scout is a Chrome side-panel agent. You ask a question about crypto prices, currencies or a calculation, and the agent calls an LLM (Gemini) in a loop, picking one custom tool per step until it has the answer. The side panel shows the whole reasoning chain: every thought, tool call and tool result, then the final answer.

An LLM alone cannot answer these questions: it does not know live prices or exchange rates, it makes arithmetic mistakes, and it cannot keep watching a price after the chat ends.

## How the loop works

Every LLM call carries the full history so far:

```
Query → LLM response → tool call → tool result → LLM response → tool call → tool result → … → final answer
```

The LLM replies with one JSON object per turn: either `{"thought", "tool", "args"}` or `{"thought", "final_answer"}`. Tool errors are sent back to the LLM as a result, so it can fix its arguments and retry. The loop stops after 10 steps.

## Tools

| Tool | What it does | Data source |
|---|---|---|
| `calculate` | Evaluates a math expression exactly (own parser, no `eval`), with functions such as `exp`, `sum`, `avg`, `fib`, `factorial` | local |
| `get_crypto_price` | Live price and 24-hour change of a coin | CoinGecko |
| `get_price_history` | Daily prices for the last 2–90 days | CoinGecko |
| `convert_currency` | Converts an amount between two fiat currencies | Frankfurter (ECB rates) |
| `send_notification` | Shows a desktop notification | `chrome.notifications` |
| `create_price_alert` | Watches a price in the background every minute and notifies when it crosses a threshold | `chrome.alarms` + CoinGecko |

Each tool has a name, a described argument schema and specific error messages, for example:

```
Unknown coin "notacoin123". Use a CoinGecko id such as "bitcoin", "ethereum", "solana" or "dogecoin".
"days" must be a whole number between 2 and 90, got 500.
Unknown name "price". Only numbers, the constants pi and e, and functions are allowed — put actual numbers in the expression.
```

## Examples and the tools the agent uses

| Example query | Tools used |
|---|---|
| Calculate the sum of the exponential values of the first 6 Fibonacci numbers. | `calculate` |
| How much is 0.35 bitcoin worth in Indian rupees right now? | `get_crypto_price`, `calculate` (sometimes `convert_currency`) |
| How did Ethereum move over the last 7 days? Give the percentage change and the average price, then notify me. | `get_price_history`, `calculate` (twice), `send_notification` |
| Watch Bitcoin and alert me when it goes 2% above the current price. | `get_crypto_price`, `calculate`, `create_price_alert` |

The full LLM logs for these runs (query, each LLM response, tool calls and tool results) are in [LLM_LOGS.md](LLM_LOGS.md).

## Install and run

1. Get a free Gemini API key from <https://aistudio.google.com/apikey>.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick this folder.
3. Click the extension icon to open the side panel.
4. Open **Settings**, paste the API key and save. The key stays in `chrome.storage.local` on your machine.
5. Click an example or type a question, then **Run agent**. **Copy log** copies the full LLM log.

## Files

- `manifest.json` — Manifest V3 config
- `tools.js` — the six tools and the tool registry
- `agent.js` — system prompt, Gemini call and the agent loop
- `sidepanel.html` / `.css` / `.js` — the UI and reasoning-chain rendering
- `background.js` — opens the side panel and runs the price-alert check
- `test/test.mjs` — tests for the tools and the loop (`npm test`, needs Node 18+)

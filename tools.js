// tools.js — the custom tools the agent can call.
// Each tool has: a clear name, a described schema, and helpful error messages.
// Works both in the extension (side panel + service worker) and in Node (for tests).

// ---------- small helpers ----------

class ToolError extends Error {}

async function fetchJson(url, what) {
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new ToolError(`Network error while fetching ${what}. Check the internet connection and try again.`);
  }
  if (res.status === 429) {
    throw new ToolError(`${what} is rate-limited right now (HTTP 429). Wait about a minute before calling this tool again.`);
  }
  if (!res.ok) {
    throw new ToolError(`${what} request failed with HTTP ${res.status}.`);
  }
  return res.json();
}

function requireString(args, key, example) {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new ToolError(`Missing required string argument "${key}". Example: ${example}`);
  }
  return v.trim();
}

function requireNumber(args, key, example) {
  const v = typeof args[key] === "string" ? Number(args[key]) : args[key];
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new ToolError(`Argument "${key}" must be a number. Example: ${example}`);
  }
  return v;
}

const round = (x, d = 4) => Number(Number(x).toFixed(d));

// ---------- 1. calculate: a safe math expression evaluator (no eval) ----------

const MATH_FUNCS = {
  exp: (x) => Math.exp(x),
  sqrt: (x) => Math.sqrt(x),
  ln: (x) => Math.log(x),
  log10: (x) => Math.log10(x),
  log2: (x) => Math.log2(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  abs: (x) => Math.abs(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x, d = 0) => Number(x.toFixed(d)),
  pow: (x, y) => Math.pow(x, y),
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  sum: (...a) => a.reduce((s, v) => s + v, 0),
  avg: (...a) => a.reduce((s, v) => s + v, 0) / a.length,
  fib: (n) => {
    if (!Number.isInteger(n) || n < 0 || n > 1000) throw new ToolError("fib(n) needs an integer n between 0 and 1000.");
    let a = 0, b = 1;
    for (let i = 0; i < n; i++) [a, b] = [b, a + b];
    return a;
  },
  factorial: (n) => {
    if (!Number.isInteger(n) || n < 0 || n > 170) throw new ToolError("factorial(n) needs an integer n between 0 and 170.");
    let r = 1;
    for (let i = 2; i <= n; i++) r *= i;
    return r;
  },
};
const MATH_CONSTS = { pi: Math.PI, e: Math.E };

function evaluateExpression(src) {
  const tokens = src.match(/\s*(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+|[A-Za-z_]\w*|\*\*|[-+*/%^(),])\s*/gy);
  if (!tokens || tokens.join("").length !== src.length) {
    throw new ToolError(`Could not parse "${src}". Use only numbers, + - * / % ^, parentheses, and functions: ${Object.keys(MATH_FUNCS).join(", ")}.`);
  }
  const t = tokens.map((s) => s.trim());
  let i = 0;
  const peek = () => t[i];
  const next = () => t[i++];
  const expect = (tok) => {
    if (next() !== tok) throw new ToolError(`Expected "${tok}" in expression "${src}". Check the parentheses.`);
  };

  function expr() {
    let v = term();
    while (peek() === "+" || peek() === "-") v = next() === "+" ? v + term() : v - term();
    return v;
  }
  function term() {
    let v = unary();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = next();
      const r = unary();
      if (op !== "*" && r === 0) throw new ToolError("Division by zero in expression.");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function unary() {
    if (peek() === "-") { next(); return -unary(); }
    if (peek() === "+") { next(); return unary(); }
    return power();
  }
  function power() {
    const base = atom();
    if (peek() === "^" || peek() === "**") { next(); return Math.pow(base, unary()); }
    return base;
  }
  function atom() {
    const tok = next();
    if (tok === undefined) throw new ToolError(`Expression "${src}" ended unexpectedly.`);
    if (tok === "(") { const v = expr(); expect(")"); return v; }
    if (/^[\d.]/.test(tok)) return Number(tok);
    if (/^[A-Za-z_]/.test(tok)) {
      const name = tok.toLowerCase();
      if (peek() === "(") {
        const fn = MATH_FUNCS[name];
        if (!fn) throw new ToolError(`Unknown function "${tok}". Available functions: ${Object.keys(MATH_FUNCS).join(", ")}.`);
        next();
        const args = [];
        if (peek() !== ")") { args.push(expr()); while (peek() === ",") { next(); args.push(expr()); } }
        expect(")");
        return fn(...args);
      }
      if (name in MATH_CONSTS) return MATH_CONSTS[name];
      throw new ToolError(`Unknown name "${tok}". Only numbers, the constants pi and e, and functions are allowed — put actual numbers in the expression.`);
    }
    throw new ToolError(`Unexpected "${tok}" in expression "${src}".`);
  }

  const value = expr();
  if (i < t.length) throw new ToolError(`Unexpected "${t[i]}" in expression "${src}".`);
  if (!Number.isFinite(value)) throw new ToolError(`Expression "${src}" did not produce a finite number (got ${value}).`);
  return value;
}

async function calculate(args) {
  const expression = requireString(args, "expression", '"sum(exp(fib(1)), exp(fib(2)))"');
  return { expression, result: evaluateExpression(expression) };
}

// ---------- 2. get_crypto_price: live price from CoinGecko ----------

const COIN_ALIASES = {
  btc: "bitcoin", eth: "ethereum", sol: "solana", doge: "dogecoin", xrp: "ripple",
  ada: "cardano", bnb: "binancecoin", ltc: "litecoin", dot: "polkadot", matic: "matic-network",
};
const coinId = (raw) => COIN_ALIASES[raw.toLowerCase()] || raw.toLowerCase().replace(/\s+/g, "-");

async function fetchSpot(coin, currency) {
  const data = await fetchJson(
    `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coin)}&vs_currencies=${encodeURIComponent(currency)}&include_24hr_change=true`,
    "CoinGecko price"
  );
  if (!data[coin]) {
    throw new ToolError(`Unknown coin "${coin}". Use a CoinGecko id such as "bitcoin", "ethereum", "solana" or "dogecoin".`);
  }
  if (data[coin][currency] === undefined) {
    throw new ToolError(`Unknown currency "${currency}". Use a 3-letter code such as "usd", "inr" or "eur".`);
  }
  return { price: data[coin][currency], change24h: data[coin][`${currency}_24h_change`] };
}

async function get_crypto_price(args) {
  const coin = coinId(requireString(args, "coin", '"bitcoin"'));
  const currency = (args.currency || "usd").toString().toLowerCase();
  const { price, change24h } = await fetchSpot(coin, currency);
  return { coin, currency, price, change_24h_percent: round(change24h ?? 0, 2), fetched_at: new Date().toISOString() };
}

// ---------- 3. get_price_history: daily closes for the last N days ----------

async function get_price_history(args) {
  const coin = coinId(requireString(args, "coin", '"bitcoin"'));
  const currency = (args.currency || "usd").toString().toLowerCase();
  const days = requireNumber(args, "days", "7");
  if (!Number.isInteger(days) || days < 2 || days > 90) {
    throw new ToolError(`"days" must be a whole number between 2 and 90, got ${days}.`);
  }
  let data;
  try {
    data = await fetchJson(
      `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coin)}/market_chart?vs_currency=${encodeURIComponent(currency)}&days=${days}&interval=daily`,
      "CoinGecko price history"
    );
  } catch (e) {
    if (/HTTP 404/.test(e.message)) throw new ToolError(`Unknown coin "${coin}". Use a CoinGecko id such as "bitcoin", "ethereum" or "solana".`);
    if (/HTTP 400/.test(e.message)) throw new ToolError(`Unknown currency "${currency}". Use a 3-letter code such as "usd", "inr" or "eur".`);
    throw e;
  }
  const prices = (data.prices || []).map(([ts, p]) => ({ date: new Date(ts).toISOString().slice(0, 10), price: round(p, 4) }));
  if (!prices.length) throw new ToolError(`No price history returned for "${coin}".`);
  return { coin, currency, days, prices };
}

// ---------- 4. convert_currency: live FX rates from Frankfurter (ECB data) ----------

async function convert_currency(args) {
  const amount = requireNumber(args, "amount", "100");
  const from = requireString(args, "from", '"USD"').toUpperCase();
  const to = requireString(args, "to", '"INR"').toUpperCase();
  if (from === to) return { amount, from, to, rate: 1, converted: amount };
  let data;
  try {
    data = await fetchJson(`https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`, "Exchange rate");
  } catch (e) {
    if (/HTTP 4(04|22)/.test(e.message)) {
      throw new ToolError(`Unknown currency code "${from}" or "${to}". Use ISO codes such as USD, INR, EUR, GBP, JPY.`);
    }
    throw e;
  }
  const rate = data.rates?.[to];
  if (rate === undefined) throw new ToolError(`No exchange rate available from ${from} to ${to}. Use ISO codes such as USD, INR, EUR, GBP, JPY.`);
  return { amount, from, to, rate, converted: round(amount * rate, 2), rate_date: data.date };
}

// ---------- 5. send_notification: desktop notification (the agent's way to "tell me") ----------

async function send_notification(args) {
  const title = requireString(args, "title", '"BTC update"');
  const message = requireString(args, "message", '"Bitcoin is at $50,000"');
  if (typeof chrome === "undefined" || !chrome.notifications) {
    throw new ToolError("Desktop notifications are not available in this environment.");
  }
  const id = await chrome.notifications.create({
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: title.slice(0, 80),
    message: message.slice(0, 300),
  });
  return { delivered: true, notification_id: id };
}

// ---------- 6. create_price_alert: continuous monitoring in the background ----------

async function create_price_alert(args) {
  const coin = coinId(requireString(args, "coin", '"bitcoin"'));
  const currency = (args.currency || "usd").toString().toLowerCase();
  const direction = requireString(args, "direction", '"above"').toLowerCase();
  if (direction !== "above" && direction !== "below") {
    throw new ToolError(`"direction" must be "above" or "below", got "${direction}".`);
  }
  const threshold = requireNumber(args, "threshold", "50000");
  if (threshold <= 0) throw new ToolError(`"threshold" must be a positive price, got ${threshold}.`);
  if (typeof chrome === "undefined" || !chrome.alarms) {
    throw new ToolError("Background monitoring is not available in this environment.");
  }
  // Validates the coin/currency now, so a typo fails here and not silently later.
  const { price } = await fetchSpot(coin, currency);
  const alert = { id: `alert_${Date.now()}`, coin, currency, direction, threshold, created_at: new Date().toISOString() };
  const { alerts = [] } = await chrome.storage.local.get("alerts");
  alerts.push(alert);
  await chrome.storage.local.set({ alerts });
  await chrome.alarms.create("price-watch", { periodInMinutes: 1 });
  return { ...alert, current_price: price, status: "watching — checked every minute; a desktop notification fires when the price crosses the threshold" };
}

// Called by the service worker every minute.
async function checkAlerts() {
  const { alerts = [] } = await chrome.storage.local.get("alerts");
  if (!alerts.length) { await chrome.alarms.clear("price-watch"); return; }
  const remaining = [];
  for (const a of alerts) {
    try {
      const { price } = await fetchSpot(a.coin, a.currency);
      const crossed = a.direction === "above" ? price >= a.threshold : price <= a.threshold;
      if (crossed) {
        await send_notification({
          title: `${a.coin} is ${a.direction} ${a.threshold} ${a.currency.toUpperCase()}`,
          message: `Current price: ${price} ${a.currency.toUpperCase()}`,
        });
      } else {
        remaining.push(a);
      }
    } catch {
      remaining.push(a); // transient failure — keep watching
    }
  }
  await chrome.storage.local.set({ alerts: remaining });
  if (!remaining.length) await chrome.alarms.clear("price-watch");
}

// ---------- tool registry (name + description + schema) ----------

const TOOLS = [
  {
    name: "calculate",
    description:
      "Evaluate a math expression exactly. Use this for ALL arithmetic — never do math in your head. " +
      "Supports + - * / % ^, parentheses, constants pi and e, and functions: exp, sqrt, ln, log10, log2, sin, cos, tan, abs, floor, ceil, " +
      "round(x, decimals), pow(x, y), min, max, sum, avg, factorial(n), fib(n) (fib(0)=0, fib(1)=1, fib(2)=1, fib(3)=2 ...). " +
      "The expression may only contain numbers, not variable names.",
    parameters: {
      expression: { type: "string", required: true, description: 'The expression, e.g. "(49418 - 47000) / 47000 * 100" or "sum(exp(fib(1)), exp(fib(2)))"' },
    },
    run: calculate,
  },
  {
    name: "get_crypto_price",
    description: "Get the live price of a cryptocurrency and its 24-hour percentage change.",
    parameters: {
      coin: { type: "string", required: true, description: 'CoinGecko coin id or ticker, e.g. "bitcoin", "ethereum", "solana", "btc"' },
      currency: { type: "string", required: false, description: 'Quote currency code, e.g. "usd", "inr", "eur". Default "usd"' },
    },
    run: get_crypto_price,
  },
  {
    name: "get_price_history",
    description: "Get the daily prices of a cryptocurrency for the last N days (oldest first, last entry is the current price).",
    parameters: {
      coin: { type: "string", required: true, description: 'CoinGecko coin id or ticker, e.g. "bitcoin"' },
      days: { type: "integer", required: true, description: "How many days back, 2 to 90" },
      currency: { type: "string", required: false, description: 'Quote currency code. Default "usd"' },
    },
    run: get_price_history,
  },
  {
    name: "convert_currency",
    description: "Convert an amount between two fiat currencies using today's reference exchange rate.",
    parameters: {
      amount: { type: "number", required: true, description: "Amount to convert, e.g. 250" },
      from: { type: "string", required: true, description: 'ISO code of the source currency, e.g. "USD"' },
      to: { type: "string", required: true, description: 'ISO code of the target currency, e.g. "INR"' },
    },
    run: convert_currency,
  },
  {
    name: "send_notification",
    description: "Show a desktop notification to the user right now. Use it when the user asks to be notified, alerted or told about a result.",
    parameters: {
      title: { type: "string", required: true, description: "Short headline, under 80 characters" },
      message: { type: "string", required: true, description: "Notification body, under 300 characters" },
    },
    run: send_notification,
  },
  {
    name: "create_price_alert",
    description:
      "Start continuous background monitoring of a cryptocurrency price. The price is checked every minute and the user gets a desktop notification as soon as it crosses the threshold.",
    parameters: {
      coin: { type: "string", required: true, description: 'CoinGecko coin id or ticker, e.g. "bitcoin"' },
      direction: { type: "string", required: true, description: '"above" to fire when price >= threshold, "below" to fire when price <= threshold' },
      threshold: { type: "number", required: true, description: "Price level to watch for, in the quote currency" },
      currency: { type: "string", required: false, description: 'Quote currency code. Default "usd"' },
    },
    run: create_price_alert,
  },
];

// Runs a tool by name. Never throws: errors come back as { error } so the LLM can read them and recover.
async function runTool(name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) {
    return { error: `Unknown tool "${name}". Available tools: ${TOOLS.map((t) => t.name).join(", ")}.` };
  }
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return { error: `"args" for ${name} must be a JSON object, e.g. ${JSON.stringify(exampleArgs(tool))}.` };
  }
  try {
    return await tool.run(args);
  } catch (e) {
    if (e instanceof ToolError) return { error: e.message };
    return { error: `Tool ${name} crashed unexpectedly: ${e.message}` };
  }
}

function exampleArgs(tool) {
  const out = {};
  for (const [k, p] of Object.entries(tool.parameters)) if (p.required) out[k] = p.type === "string" ? "..." : 0;
  return out;
}

function describeTools() {
  return TOOLS.map((t) => {
    const params = Object.entries(t.parameters)
      .map(([k, p]) => `    - ${k} (${p.type}, ${p.required ? "required" : "optional"}): ${p.description}`)
      .join("\n");
    return `- ${t.name}: ${t.description}\n  args:\n${params}`;
  }).join("\n");
}

export { TOOLS, runTool, describeTools, checkAlerts, evaluateExpression };

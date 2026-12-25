// sidepanel.js — UI: settings, running the agent, and rendering the reasoning chain.
import { runAgent } from "./agent.js";

const $ = (id) => document.getElementById(id);
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const RETIRED_MODELS = ["gemini-2.5-flash"]; // saved by older versions; no longer served
const pickModel = (m) => (!m || RETIRED_MODELS.includes(m) ? DEFAULT_MODEL : m);
const log = []; // plain-text log of everything, for "Copy log"

// ---------- settings ----------

async function loadSettings() {
  const { apiKey = "", model } = await chrome.storage.local.get(["apiKey", "model"]);
  $("apiKey").value = apiKey;
  $("model").value = pickModel(model);
  if (!apiKey) $("settings").hidden = false;
}

$("settingsToggle").addEventListener("click", () => { $("settings").hidden = !$("settings").hidden; });

$("saveSettings").addEventListener("click", async () => {
  await chrome.storage.local.set({ apiKey: $("apiKey").value.trim(), model: $("model").value.trim() || DEFAULT_MODEL });
  $("settingsStatus").textContent = "Saved";
  setTimeout(() => { $("settingsStatus").textContent = ""; $("settings").hidden = true; }, 800);
});

// ---------- rendering the reasoning chain ----------

function addCard(kind, label, { thought, text, code } = {}) {
  const card = document.createElement("div");
  card.className = `card ${kind}`;
  const head = document.createElement("div");
  head.className = "label";
  head.textContent = label;
  card.append(head);
  if (thought) {
    const t = document.createElement("div");
    t.className = "thought";
    t.textContent = thought;
    card.append(t);
  }
  if (text) {
    const p = document.createElement("div");
    p.textContent = text;
    card.append(p);
  }
  if (code !== undefined) {
    const pre = document.createElement("pre");
    pre.textContent = code;
    card.append(pre);
  }
  $("chain").append(card);
  card.scrollIntoView({ block: "end" });
  return card;
}

function onEvent(ev) {
  switch (ev.type) {
    case "query":
      log.push(`\n=== USER QUERY ===\n${ev.text}`);
      addCard("query", "Query", { text: ev.text });
      break;
    case "llm":
      log.push(`\n--- LLM RESPONSE (call ${ev.step}) ---\n${ev.raw}`);
      break;
    case "tool_call":
      log.push(`\n--- TOOL CALL (step ${ev.step}) ---\n${ev.tool}(${JSON.stringify(ev.args)})`);
      addCard("tool_call", `Step ${ev.step} · tool call`, { thought: ev.thought, code: `${ev.tool}(${JSON.stringify(ev.args, null, 2)})` });
      break;
    case "tool_result": {
      log.push(`\n--- TOOL RESULT (step ${ev.step}) ---\n${JSON.stringify(ev.result)}`);
      const failed = ev.result && ev.result.error !== undefined;
      addCard(`tool_result${failed ? " failed" : ""}`, `Step ${ev.step} · ${failed ? "tool error" : "tool result"}`, { code: JSON.stringify(ev.result, null, 2) });
      break;
    }
    case "final":
      log.push(`\n=== FINAL ANSWER ===\n${ev.text}`);
      addCard("final", "Final answer", { thought: ev.thought, text: ev.text });
      break;
    case "error":
      log.push(`\n=== ERROR ===\n${ev.text}`);
      addCard("error", "Error", { text: ev.text });
      break;
  }
}

// ---------- running ----------

async function run() {
  const query = $("query").value.trim();
  if (!query) return;
  const stored = await chrome.storage.local.get(["apiKey", "model"]);
  const apiKey = stored.apiKey;
  const model = pickModel(stored.model);
  if (!apiKey) {
    $("settings").hidden = false;
    onEvent({ type: "error", text: "Add your Gemini API key in Settings first." });
    return;
  }
  $("run").disabled = true;
  $("run").textContent = "Running...";
  $("query").value = "";
  try {
    await runAgent({ query, apiKey, model, onEvent });
  } catch (e) {
    onEvent({ type: "error", text: e.message });
  } finally {
    $("run").disabled = false;
    $("run").textContent = "Run agent";
  }
}

$("run").addEventListener("click", run);
$("query").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); run(); }
});
document.querySelectorAll(".chip").forEach((chip) =>
  chip.addEventListener("click", () => { $("query").value = chip.textContent; $("query").focus(); })
);
$("clear").addEventListener("click", () => { $("chain").textContent = ""; log.length = 0; });
$("copyLog").addEventListener("click", async () => {
  await navigator.clipboard.writeText(log.join("\n").trim());
  $("copyLog").textContent = "Copied";
  setTimeout(() => { $("copyLog").textContent = "Copy log"; }, 1000);
});

loadSettings();

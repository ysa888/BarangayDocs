// api/analytics-report.js  (Vercel serverless function, free plan)
// Gemini Interactions API. Primary model gemini-3.8-flash, backup gemini-3.5-flash-lite.
// Needs one Vercel environment variable: GEMINI_API_KEY
// Only signed-in admins can use it, and the key never reaches the browser.
const PROJECT = "barangaydocs-df957";
const PRIMARY = "gemini-3.8-flash";
const FALLBACK = "gemini-3.5-flash-lite"; // GA, same API; used only if PRIMARY stays busy (503)
const MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models/";
const RETRY_WAITS = [2000, 4000, 8000]; // exponential backoff, only for HTTP 503
const ATTEMPT_MS = 20000; // max time for one Gemini call
const BUDGET_MS = 55000; // max time for the whole request (retries + fallback)
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const ORIGINS = [
  "https://barangaydocs-df957.web.app",
  "https://barangaydocs-df957.firebaseapp.com",
  "https://barangaydocs-pcpage.vercel.app",
  "http://localhost:5000", "http://localhost:3000", "http://127.0.0.1:5500",
];
const COOLDOWN_MS = 15000;
const lastCall = new Map(); // best effort: per warm server instance

const PROMPT = [
  "You write short analytics reports for the officials of Barangay Banicain, Olongapo City, Philippines.",
  "Below the line DATA is JSON with aggregated numbers about document requests, priority sectors (PWD, Senior, Pregnant) and the FAQ chatbot, for the filters the admin picked.",
  "Rules:",
  "- Plain, friendly English for non-technical staff. No jargon.",
  "- Use ONLY numbers present in the data. Never invent figures, causes or trends you cannot see.",
  "- If total requests are under 20, say conclusions are tentative.",
  "- Compare priority sectors with Regular on processing time when data exists. Mention unanswered FAQ questions and rejection rates when they matter.",
  "- Each item is one sentence. Do not identify or guess any individual.",
  "Reply with ONLY one JSON object, no markdown and no code fences, exactly in this shape:",
  "{\"headline\": string, \"summary\": string (2-3 sentences), \"findings\": string[3-5], \"concerns\": string[0-4, empty if nothing is wrong], \"actions\": string[3-5 concrete steps]}",
  "DATA:",
].join("\n");

const clip = (v, n) => String(v || "").slice(0, n);
const list = (a, k) => (Array.isArray(a) ? a : []).slice(0, k).map((x) => clip(x, 300)).filter(Boolean);

// Privacy: the page already sends only totals. As a second guard, mask anything that
// looks like an email or a phone/ID number inside the few free-text fields.
const scrub = (v) => {
  if (typeof v === "string") {
    return v.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]").replace(/\+?\d[\d\s().-]{5,}\d/g, "[number]");
  }
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
  return v;
};

// Interactions API answer: steps[] -> type "model_output" -> content[] -> type "text"
const outputText = (d) => (Array.isArray(d && d.steps) ? d.steps : [])
    .filter((s) => s && s.type === "model_output")
    .flatMap((s) => (Array.isArray(s.content) ? s.content : []))
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text).join("");

const parseJson = (text) => {
  const t = text.replace(/```(?:json)?/gi, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no JSON object");
  return JSON.parse(t.slice(a, b + 1));
};

// Gemini HTTP status -> what we tell the page (never the key, never Google's raw body)
const upstream = (status) => {
  if (status === 429) return [429, "AI quota or rate limit reached. Please wait a while before trying again."];
  if (status === 400) return [502, "AI request was rejected (400). Check the model and request format."];
  if (status === 401 || status === 403) return [502, "AI key was rejected (" + status + "). Check GEMINI_API_KEY in Vercel."];
  if (status === 404) return [502, "AI model or endpoint not found (404)."];
  return [502, "AI service error (" + status + "). Try again in a moment."];
};
const BOTH_DOWN = "The AI service is very busy right now. Gemini 3.8 Flash and the backup model are both unavailable. Please try again in a few minutes.";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Logs only model, status and Google's error code. Never the prompt, the data or the key.
const logErr = (model, tag, r) => console.error(`[ai-report] model=${model} ${tag} status=${r.status}` + (r.info ? " " + r.info : ""));

// One Gemini call. Returns {status, data} on success or {status, info}. status 0 = network error or timeout.
async function askGemini(model, input, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const g = await fetch(GEMINI_URL, {
      method: "POST",
      signal: ctl.signal,
      headers: {"Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY},
      body: JSON.stringify({
        model,
        input, // prompt + aggregated numbers
        store: false, // do not keep the request or answer on Google's side
        generation_config: {
          temperature: 0.3,
          thinking_level: "low", // supported by both models ("minimal" is not on 3.8 Flash)
          max_output_tokens: 2048, // room for the report plus a little thinking
        },
      }),
    });
    if (g.ok) return {status: 200, data: await g.json()};
    let info = "";
    try { // Google's error code (and message, except on 400 where it could echo request text)
      const e = JSON.parse(await g.text()).error || {};
      info = (e.status || "") + (g.status === 400 ? "" : " " + clip(e.message, 120));
    } catch (e) { /* body was not JSON */ }
    return {status: g.status, info: info.trim()};
  } catch (e) {
    return {status: 0, info: e && e.name === "AbortError" ? "timeout" : "network error"};
  } finally {
    clearTimeout(timer);
  }
}

// Retries ONLY HTTP 503, with backoff waits. Every other status is returned at once.
async function runModel(model, input, deadline, waits) {
  for (let i = 0; ; i++) {
    const left = deadline - Date.now();
    if (left < 3000) return {status: 0, info: "time budget used up"};
    const r = await askGemini(model, input, Math.min(ATTEMPT_MS, left));
    if (r.status !== 503 || i >= waits.length) return r;
    if (deadline - Date.now() < waits[i] + 3000) return r; // no time left to wait and retry
    logErr(model, `attempt ${i + 1} busy, retrying in ${waits[i] / 1000}s`, r);
    await sleep(waits[i]);
  }
}

// Free check (no tokens): does the backup model exist for this key? Only a clear 400/403/404 says no.
async function fallbackExists() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(MODELS_URL + FALLBACK, {headers: {"x-goog-api-key": process.env.GEMINI_API_KEY}, signal: ctl.signal});
    if ([400, 403, 404].includes(r.status)) { logErr(FALLBACK, "availability check", {status: r.status}); return false; }
    return true;
  } catch (e) {
    return true; // check itself failed: not proof the model is gone, so still try it
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async (req, res) => {
  const origin = req.headers.origin;
  if (ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({error: "POST only"});
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({error: "Server key missing"});

  // 1) Who is calling? Read the Firebase ID token's uid, then let Firestore itself
  //    check the token (it rejects fake ones) and confirm admins/{uid}.role === "admin".
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  let uid;
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    if (p.aud !== PROJECT || !p.sub) throw new Error("wrong project");
    uid = p.sub;
  } catch (e) {
    return res.status(401).json({error: "Sign in first."});
  }
  const fs = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/admins/${uid}`,
      {headers: {Authorization: "Bearer " + token}});
  const adminDoc = fs.ok ? await fs.json() : null;
  if (!adminDoc || !adminDoc.fields || !adminDoc.fields.role || adminDoc.fields.role.stringValue !== "admin") {
    return res.status(403).json({error: "Admins only."});
  }

  // 2) Validate input + cooldown
  const summary = req.body && req.body.summary;
  const json = JSON.stringify(summary ? scrub(summary) : null);
  if (!summary || typeof summary !== "object" || json.length > 20000) return res.status(400).json({error: "Invalid summary."});
  if (Date.now() - (lastCall.get(uid) || 0) < COOLDOWN_MS) return res.status(429).json({error: "Please wait a moment."});
  lastCall.set(uid, Date.now());
  const fail = (code, msg) => { lastCall.delete(uid); return res.status(code).json({error: msg}); };

  // 3) One small Gemini call: primary model with 503 retries, then the backup model
  const input = PROMPT + "\n" + json, deadline = Date.now() + BUDGET_MS;
  let used = PRIMARY, r = await runModel(PRIMARY, input, deadline, RETRY_WAITS);
  if (r.status === 503 || r.status === 0) { // still busy (or unreachable) after all retries
    logErr(PRIMARY, "unavailable, trying backup", r);
    if (!(await fallbackExists())) return fail(503, BOTH_DOWN);
    used = FALLBACK;
    r = await runModel(FALLBACK, input, deadline, []);
    if (r.status !== 200) { logErr(FALLBACK, "backup failed", r); return fail(503, BOTH_DOWN); }
  } else if (r.status !== 200) {
    logErr(PRIMARY, "not retried", r); // 400, 401, 403, 404, 429, 500...: retrying would not help
    const [code, msg] = upstream(r.status);
    return fail(code, msg);
  }

  try {
    const d = r.data;
    if (d.status && d.status !== "completed") throw new Error("status " + d.status);
    const out = parseJson(outputText(d));
    if (!out.headline || !out.summary) throw new Error("missing fields");
    return res.status(200).json({
      headline: clip(out.headline, 300), summary: clip(out.summary, 900),
      findings: list(out.findings, 5), concerns: list(out.concerns, 4), actions: list(out.actions, 5),
      model: used, generatedAt: Date.now(), cached: false,
    });
  } catch (e) {
    console.error("Bad Gemini answer:", e.message);
    return fail(502, "AI returned an unreadable answer. Try again.");
  }
};
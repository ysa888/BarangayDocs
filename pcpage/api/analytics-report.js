// api/analytics-report.js  (Vercel serverless function, free plan)
// Needs one Vercel environment variable: GEMINI_API_KEY  (optional: GEMINI_MODEL)
// Only signed-in admins can use it, and the key never reaches the browser.
const PROJECT = "barangaydocs-df957";
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const ORIGINS = [
  "https://barangaydocs-df957.web.app",
  "https://barangaydocs-df957.firebaseapp.com",
  "https://barangaydocs-pcpage.vercel.app",
  "http://localhost:5000", "http://localhost:3000", "http://127.0.0.1:5500",
];
const COOLDOWN_MS = 15000;
const lastCall = new Map(); // best effort: per warm server instance

const SYSTEM = [
  "You write short analytics reports for the officials of Barangay Banicain, Olongapo City, Philippines.",
  "The input is JSON with aggregated numbers about document requests, priority sectors (PWD, Senior, Pregnant) and the FAQ chatbot, for the filters the admin picked.",
  "Rules:",
  "- Plain, friendly English for non-technical staff. No jargon.",
  "- Use ONLY numbers present in the input. Never invent figures, causes or trends you cannot see.",
  "- If total requests are under 20, say conclusions are tentative.",
  "- Compare priority sectors with Regular on processing time when data exists. Mention unanswered FAQ questions and rejection rates when they matter.",
  "- findings: 3 to 5 items. concerns: 0 to 4 items (empty if nothing is wrong). actions: 3 to 5 concrete, practical steps.",
  "- Each item is one sentence. Do not identify any individual.",
].join("\n");

const SCHEMA = {
  type: "OBJECT",
  properties: {
    headline: {type: "STRING"}, summary: {type: "STRING"},
    findings: {type: "ARRAY", items: {type: "STRING"}},
    concerns: {type: "ARRAY", items: {type: "STRING"}},
    actions: {type: "ARRAY", items: {type: "STRING"}},
  },
  required: ["headline", "summary", "findings", "concerns", "actions"],
};
const clip = (v, n) => String(v || "").slice(0, n);
const list = (a, k) => (Array.isArray(a) ? a : []).slice(0, k).map((x) => clip(x, 300)).filter(Boolean);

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
  const json = JSON.stringify(summary || null);
  if (!summary || typeof summary !== "object" || json.length > 20000) return res.status(400).json({error: "Invalid summary."});
  if (Date.now() - (lastCall.get(uid) || 0) < COOLDOWN_MS) return res.status(429).json({error: "Please wait a moment."});
  lastCall.set(uid, Date.now());

  // 3) One small Gemini call
  const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST",
    headers: {"Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY},
    body: JSON.stringify({
      systemInstruction: {parts: [{text: SYSTEM}]},
      contents: [{role: "user", parts: [{text: json}]}],
      generationConfig: {
        temperature: 0.3, maxOutputTokens: 1200,
        responseMimeType: "application/json", responseSchema: SCHEMA,
        thinkingConfig: {thinkingBudget: 0}, // remove this line if you switch to a Pro model
      },
    }),
  });
  if (!g.ok) { console.error("Gemini error", g.status, (await g.text()).slice(0, 500)); return res.status(502).json({error: "AI service error."}); }
  try {
    const d = await g.json();
    const out = JSON.parse(d.candidates[0].content.parts.map((p) => p.text || "").join(""));
    return res.status(200).json({
      headline: clip(out.headline, 300), summary: clip(out.summary, 900),
      findings: list(out.findings, 5), concerns: list(out.concerns, 4), actions: list(out.actions, 5),
      model: MODEL, generatedAt: Date.now(), cached: false,
    });
  } catch (e) {
    console.error("Bad Gemini answer", e);
    return res.status(502).json({error: "AI returned an unreadable answer."});
  }
};
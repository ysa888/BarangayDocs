/**
 * BarangayDocs - Cloud Functions
 *
 * Stage 1: Gemini AI backend (endpoint `aiChat`).
 * Stage 2: answers are grounded in approved knowledge stored in Firestore
 *          (see knowledge.js); unanswered questions are saved for review.
 * Stage 3: on-demand AI analytics report for admins
 *          (callable `generateAnalyticsReport`).
 *
 * The Gemini API key lives in Firebase Secret Manager (never in the
 * frontend or in source control).
 */

const crypto = require("crypto");
const {setGlobalOptions} = require("firebase-functions");
const {onRequest, onCall, HttpsError} = require("firebase-functions/v2/https");
const {defineSecret, defineString} = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const {initializeApp} = require("firebase-admin/app");
const {getFirestore, FieldValue} = require("firebase-admin/firestore");

const {createKnowledgeStore, logUnanswered} = require("./knowledge");
const {createHandler} = require("./handler");

initializeApp();

// For cost control: max containers running at the same time (per function).
setGlobalOptions({maxInstances: 10});

// ---------------------------------------------------------------------------
// Configuration (unchanged from Stage 1)
// ---------------------------------------------------------------------------

// Secret: set with `firebase functions:secrets:set GEMINI_API_KEY`.
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");

// Model name is a normal (non-secret) parameter so you can switch models
// without editing code. Override it in functions/.env (GEMINI_MODEL=...).
const GEMINI_MODEL = defineString("GEMINI_MODEL", {
  default: "gemini-2.5-flash",
});

// Websites allowed to call this endpoint from a browser (CORS).
// Replace the Vercel entry with your real Vercel domain.
const ALLOWED_ORIGINS = [
  "https://barangaydocs-df957.web.app",
  "https://barangaydocs-df957.firebaseapp.com",
  "https://barangaydocs-pcpage.vercel.app",
  "http://localhost:5000",
  "http://localhost:3000",
  "http://127.0.0.1:5500",
];

// ---------------------------------------------------------------------------
// POST /aiChat   body: {"message": "..."}
//   -> {"reply", "answered", "sources", ["questionSaved"]}
// ---------------------------------------------------------------------------

// The knowledge store is created on first use (keeps cold starts light).
let knowledgeStore = null;
const getKnowledgeStore = () => {
  if (!knowledgeStore) {
    knowledgeStore = createKnowledgeStore(getFirestore());
  }
  return knowledgeStore;
};

const handler = createHandler({
  getApiKey: () => GEMINI_API_KEY.value(),
  getModel: () => GEMINI_MODEL.value(),
  getEntries: () => getKnowledgeStore().getEntries(),
  logUnanswered: (question, reason) => {
    return logUnanswered(getFirestore(), FieldValue, question, reason);
  },
  logger: logger,
  allowedOrigins: ALLOWED_ORIGINS,
});

const options = {
  secrets: [GEMINI_API_KEY],
  cors: ALLOWED_ORIGINS,
  timeoutSeconds: 30,
};

exports.aiChat = onRequest(options, handler);

// ---------------------------------------------------------------------------
// Callable: generateAnalyticsReport   (admin analytics page, on click only)
//   in:  {summary: {...aggregated numbers...}, force: boolean}
//   out: {headline, summary, findings, concerns, actions, model,
//         generatedAt, cached}
// Same numbers within 24h reuse the saved report (no Gemini call, no tokens).
// ---------------------------------------------------------------------------

const REPORT_CACHE_MS = 24 * 60 * 60 * 1000;
const REPORT_COOLDOWN_MS = 15 * 1000;
const REPORT_MAX_INPUT = 20000;

const REPORT_SYSTEM = [
  "You write short analytics reports for the officials of Barangay",
  "Banicain, Olongapo City, Philippines.",
  "The input is JSON with aggregated numbers about document requests,",
  "priority sectors (PWD, Senior, Pregnant) and the FAQ chatbot, for the",
  "filters the admin picked.",
  "Rules:",
  "- Plain, friendly English for non-technical staff. No jargon.",
  "- Use ONLY numbers present in the input. Never invent figures, causes",
  "  or trends you cannot see.",
  "- If total requests are under 20, say conclusions are tentative.",
  "- Compare priority sectors with Regular on processing time when data",
  "  exists. Mention unanswered FAQ questions and rejection rates when",
  "  they matter.",
  "- findings: 3 to 5 items. concerns: 0 to 4 items (empty if nothing is",
  "  wrong). actions: 3 to 5 concrete, practical steps.",
  "- Each item is one sentence. Do not identify any individual.",
].join("\n");

const REPORT_SCHEMA = {
  type: "OBJECT",
  properties: {
    headline: {type: "STRING"},
    summary: {type: "STRING"},
    findings: {type: "ARRAY", items: {type: "STRING"}},
    concerns: {type: "ARRAY", items: {type: "STRING"}},
    actions: {type: "ARRAY", items: {type: "STRING"}},
  },
  required: ["headline", "summary", "findings", "concerns", "actions"],
};

const clipText = (v, n) => String(v || "").slice(0, n);
const clipList = (a, k) => {
  return (Array.isArray(a) ? a : []).slice(0, k)
      .map((x) => clipText(x, 300)).filter(Boolean);
};

exports.generateAnalyticsReport = onCall(
    {
      secrets: [GEMINI_API_KEY],
      cors: ALLOWED_ORIGINS,
      timeoutSeconds: 60,
      memory: "256MiB",
      maxInstances: 3,
    },
    async (req) => {
      if (!req.auth) {
        throw new HttpsError("unauthenticated", "Sign in first.");
      }
      const db = getFirestore();
      const uid = req.auth.uid;
      const admin = await db.doc(`admins/${uid}`).get();
      if (!admin.exists || admin.data().role !== "admin") {
        throw new HttpsError("permission-denied", "Admins only.");
      }

      const summary = req.data && req.data.summary;
      const json = JSON.stringify(summary || null);
      if (!summary || typeof summary !== "object" ||
          json.length > REPORT_MAX_INPUT) {
        throw new HttpsError("invalid-argument", "Invalid summary.");
      }

      const model = GEMINI_MODEL.value();

      // 1) Saved report for identical numbers: no Gemini call.
      const hash = crypto.createHash("sha256").update(model + json)
          .digest("hex");
      const cacheRef = db.doc(`aiReportCache/${hash}`);
      if (!req.data.force) {
        const hit = await cacheRef.get();
        if (hit.exists && Date.now() - hit.data().at < REPORT_CACHE_MS) {
          return {...hit.data().report, cached: true};
        }
      }

      // 2) Per-admin cooldown (only when a real Gemini call is coming).
      const cdRef = db.doc(`aiReportCache/cooldown_${uid}`);
      const last = await cdRef.get();
      if (last.exists && Date.now() - last.data().at < REPORT_COOLDOWN_MS) {
        throw new HttpsError("resource-exhausted", "Please wait a moment.");
      }
      await cdRef.set({at: Date.now()});

      // 3) One small Gemini call.
      const url = "https://generativelanguage.googleapis.com/v1beta/models/" +
        model + ":generateContent";
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY.value(),
        },
        body: JSON.stringify({
          systemInstruction: {parts: [{text: REPORT_SYSTEM}]},
          contents: [{role: "user", parts: [{text: json}]}],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 1200,
            responseMimeType: "application/json",
            responseSchema: REPORT_SCHEMA,
            // No hidden "thinking" tokens on Flash models. Remove this
            // line if you switch GEMINI_MODEL to a Pro model.
            thinkingConfig: {thinkingBudget: 0},
          },
        }),
      });
      if (!res.ok) {
        logger.error("Gemini report error", res.status,
            (await res.text()).slice(0, 500));
        throw new HttpsError("internal", "AI service error.");
      }

      let out;
      try {
        const data = await res.json();
        out = JSON.parse(data.candidates[0].content.parts
            .map((p) => p.text || "").join(""));
      } catch (e) {
        logger.error("Gemini report: unreadable answer", e);
        throw new HttpsError("internal", "AI returned an unreadable answer.");
      }

      const report = {
        headline: clipText(out.headline, 300),
        summary: clipText(out.summary, 900),
        findings: clipList(out.findings, 5),
        concerns: clipList(out.concerns, 4),
        actions: clipList(out.actions, 5),
        model: model,
        generatedAt: Date.now(),
      };
      await cacheRef.set({at: Date.now(), report: report});
      return {...report, cached: false};
    },
);

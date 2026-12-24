/* Wattson - KI-Assistent der E-Mobilwerkstatt: fragt OpenAI direkt */
import fs from "node:fs";

const MODELL = process.env.OPENAI_MODEL || "gpt-6-luna";
const daten = JSON.parse(fs.readFileSync(new URL("./firmendaten.json", import.meta.url), "utf8"));
const vorlage = fs.readFileSync(new URL("./anweisungen.txt", import.meta.url), "utf8");

const ZEICHEN_MAX = 1000;      // pro Kundenfrage
const VERLAUF_MAX = 12;        // so viele Nachrichten gehen mit
const PRO_KUNDE = 20;          // Fragen je 10 Minuten
const PRO_TAG = 400;           // Schutz fuer das OpenAI-Guthaben

const datumISO = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(d);
const datumDE = (iso) => iso.split("-").reverse().join(".");

export function anweisungen(jetzt = new Date()) {
  const heute = datumISO(jetzt);
  const u = daten.urlaub;
  let urlaub = "URLAUB: Aktuell kein Betriebsurlaub.";
  if (u && u.von && u.bis && heute >= u.von && heute <= u.bis) {
    const wieder = new Date(u.bis + "T12:00:00Z");
    wieder.setUTCDate(wieder.getUTCDate() + 1);
    const ab = datumDE(wieder.toISOString().slice(0, 10));
    urlaub =
      `URLAUB: Wir haben vom ${datumDE(u.von)} bis einschließlich ${datumDE(u.bis)} Urlaub und sind nicht erreichbar, ` +
      `auch nicht per Telefon, WhatsApp oder E-Mail. Ab dem ${ab} sind wir wieder da. ${u.zusatz || ""}\n` +
      "Weise während des Urlaubs einmal pro Gespräch in einem kurzen Satz darauf hin, wenn es um Termine, Anfragen oder Kontakt geht. " +
      "Biete während des Urlaubs weder WhatsApp noch Anrufe an, auch nicht in der Abschlussfrage. " +
      `Verweise stattdessen auf das Kontaktformular; Antworten kommen ab dem ${ab}. Online-Termine über die Links sind weiter möglich.`;
  }
  const tag = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "long" }).format(jetzt);
  return vorlage
    .replace("{{ADRESSE}}", daten.adresse)
    .replace("{{OEFFNUNGSZEITEN}}", daten.oeffnungszeiten)
    .replace("{{HEUTE}}", `${tag}, ${datumDE(heute)}`)
    .replace("{{URLAUB}}", urlaub);
}

const zugriffe = new Map();
let tag = "", heuteGesamt = 0;
function erlaubt(ip) {
  const jetzt = Date.now(), heute = datumISO(new Date());
  if (heute !== tag) { tag = heute; heuteGesamt = 0; }
  if (heuteGesamt >= PRO_TAG) return false;
  if (zugriffe.size > 5000) zugriffe.clear();
  const liste = (zugriffe.get(ip) || []).filter((t) => jetzt - t < 600000);
  if (liste.length >= PRO_KUNDE) return false;
  liste.push(jetzt);
  zugriffe.set(ip, liste);
  heuteGesamt++;
  return true;
}

function verlaufPruefen(roh) {
  if (!Array.isArray(roh)) return null;
  const v = [];
  for (const n of roh.slice(-VERLAUF_MAX)) {
    if (!n || (n.rolle !== "kunde" && n.rolle !== "wattson") || typeof n.text !== "string") return null;
    const text = n.text.trim().slice(0, n.rolle === "kunde" ? ZEICHEN_MAX : 3000);
    if (text) v.push({ role: n.rolle === "kunde" ? "user" : "assistant", content: text });
  }
  return v.length && v[v.length - 1].role === "user" ? v : null;
}

export async function chat(req, res) {
  const herkunft = req.get("origin");
  if (herkunft) {
    let host = "";
    try { host = new URL(herkunft).host; } catch {}
    if (host !== req.get("host")) return res.status(403).json({ fehler: "herkunft" });
  }
  const verlauf = verlaufPruefen(req.body?.verlauf);
  if (!verlauf) return res.status(400).json({ fehler: "eingabe" });
  const ip = req.get("cf-connecting-ip") || (req.get("x-forwarded-for") || "").split(",")[0].trim() || req.ip;
  if (!erlaubt(ip)) return res.status(429).json({ fehler: "zuviel" });

  try {
    const antwort = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({ model: MODELL, instructions: anweisungen(), input: verlauf, store: false, reasoning: { effort: "low" }, max_output_tokens: 3000 }),
      signal: AbortSignal.timeout(45000)
    });
    if (!antwort.ok) throw new Error(`OpenAI ${antwort.status}: ${(await antwort.text()).slice(0, 400)}`);
    const d = await antwort.json();
    const text = (d.output || [])
      .filter((o) => o.type === "message")
      .flatMap((o) => o.content || [])
      .map((c) => c.text || c.refusal || "")
      .join("")
      .trim();
    if (!text) throw new Error("leere Antwort von OpenAI");
    res.json({ text });
  } catch (e) {
    console.error("Wattson:", e.message);
    res.status(502).json({ fehler: "ki" });
  }
}

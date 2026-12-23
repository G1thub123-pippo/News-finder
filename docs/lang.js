// Traduttore che gira sul telefono, gratis e senza servizi esterni a pagamento.
// I "dizionari" sono modelli di traduzione Opus-MT (Università di Helsinki) convertiti per il browser:
// si scaricano una volta dalle Impostazioni e poi restano sul telefono.

export const TJS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
export const LANGS = { it: "Italiano", en: "English", fr: "Français", es: "Español", de: "Deutsch" };
const NAMES = { it: "italiano", en: "inglese", fr: "francese", es: "spagnolo", de: "tedesco" };
const PAIRS = new Set(["en-it", "it-en", "it-fr", "en-fr", "fr-en", "en-es", "es-en", "en-de", "de-en"]);
const DKEY = "nf-dicts";

export const pairName = (p) => { const [a, b] = p.split("-"); return `${NAMES[a]} → ${NAMES[b]}`; };

// percorso di traduzione: diretto se esiste, altrimenti passando dall'inglese
export function pathFor(src, tgt) {
  if (!src || !tgt || src === tgt) return [];
  if (PAIRS.has(`${src}-${tgt}`)) return [`${src}-${tgt}`];
  const r = [];
  if (src !== "en") { if (!PAIRS.has(`${src}-en`)) return null; r.push(`${src}-en`); }
  if (tgt !== "en") { if (!PAIRS.has(`en-${tgt}`)) return null; r.push(`en-${tgt}`); }
  return r;
}

// dizionari utili per leggere nella lingua scelta (le notizie arrivano in italiano o in inglese)
export function neededFor(tgt) {
  const s = new Set();
  for (const src of ["en", "it", "fr", "es", "de"]) if (src !== tgt) (pathFor(src, tgt) || []).forEach((p) => s.add(p));
  return [...s].sort((a, b) => (a.startsWith("en") || a.startsWith("it") ? -1 : 1) - (b.startsWith("en") || b.startsWith("it") ? -1 : 1));
}

const flags = () => { try { return JSON.parse(localStorage.getItem(DKEY) || "{}"); } catch { return {}; } };
export const hasDict = (p) => !!flags()[p];
export const canTranslate = (src, tgt) => { const p = pathFor(src, tgt); return !!p && p.every(hasDict); };

// Il lavoro pesante (scaricare i dizionari e tradurre) gira in sottofondo, in tr-worker.js,
// così lo schermo non si blocca mentre l'app traduce.
let W = null, seq = 0;
const waiting = new Map();
function worker() {
  if (W) return W;
  W = new Worker(new URL("./tr-worker.js", import.meta.url), { type: "module" });
  W.onmessage = ({ data }) => {
    const w = waiting.get(data.id); if (!w) return;
    if (data.progress) return w.onProgress?.(...data.progress);
    if (data.step) return w.onStep?.(...data.step);
    waiting.delete(data.id);
    data.error ? w.reject(new Error(data.error)) : w.resolve(data);
  };
  W.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error(e.message || "worker")); waiting.clear(); W = null; };
  return W;
}
function call(msg, cb = {}) {
  return new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject, ...cb }); worker().postMessage({ id, ...msg }); });
}

export async function loadDict(pair, onProgress) {
  await call({ op: "load", pair }, { onProgress });
  const f = flags(); f[pair] = true; localStorage.setItem(DKEY, JSON.stringify(f));
}

export async function removeDict(pair) {
  try { await call({ op: "drop", pair }); } catch { /* niente da togliere */ }
  const f = flags(); delete f[pair]; localStorage.setItem(DKEY, JSON.stringify(f));
  try {
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      for (const k of await c.keys()) if (k.url.includes(`opus-mt-${pair}/`)) await c.delete(k);
    }
  } catch { /* cache non disponibile */ }
}

// traduce un elenco di testi; onStep(n, tot) per mostrare l'avanzamento
export async function translate(texts, src, tgt, onStep) {
  const path = pathFor(src, tgt);
  if (!path) throw new Error("coppia non disponibile");
  let cur = texts.slice();
  for (const pair of path) {
    if (!hasDict(pair)) throw Object.assign(new Error("manca il dizionario"), { pair });
    cur = (await call({ op: "tr", pair, texts: cur }, { onStep })).out;
  }
  return cur;
}

const STOP = {
  it: " il lo la gli le un una di da in con su per che non sono della delle degli del nel nella anche come più questo questa essere ",
  en: " the and of to in is that for with on are was were this from by be has have which their its not ",
  fr: " le la les des une est et dans pour que qui sur avec pas sont du au aux ces cette ",
  es: " el la los las una es y en para que por con del se no son al este esta como ",
  de: " der die das und ist nicht mit den dem ein eine zu von für auf sich auch des im ",
};
export function detectLang(text) {
  const w = (" " + (text || "").toLowerCase().replace(/[^\p{L}\s]/gu, " ") + " ").split(/\s+/).slice(0, 400);
  let best = "en", bs = -1;
  for (const [l, st] of Object.entries(STOP)) { const n = w.filter((x) => x && st.includes(" " + x + " ")).length; if (n > bs) { bs = n; best = l; } }
  return best;
}

// estrae il testo leggibile da una pagina web (solo testo, niente codice della pagina)
export function extractArticle(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,noscript,nav,header,footer,aside,form,iframe,svg,button,figure figcaption").forEach((e) => e.remove());
  const title = doc.querySelector('meta[property="og:title"]')?.content || doc.querySelector("h1")?.textContent || doc.title || "";
  const roots = [doc.querySelector("article"), doc.querySelector("main"), doc.body].filter(Boolean);
  let paras = [];
  for (const r of roots) {
    paras = [...r.querySelectorAll("p,h2,h3,li")].map((e) => e.textContent.replace(/\s+/g, " ").trim()).filter((t) => t.length > 50);
    if (paras.join(" ").length > 600) break;
  }
  const seen = new Set(), out = [];
  let size = 0;
  for (const p of paras) { if (seen.has(p)) continue; seen.add(p); out.push(p); size += p.length; if (out.length >= 40 || size > 9000) break; }
  return { title: title.trim(), paras: out };
}

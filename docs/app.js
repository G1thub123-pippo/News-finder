// News finder.
// I dati arrivano da data/*.json, aggiornati ogni mattina dalla ricerca automatica (scanner/scan.py).
// Il motore che capisce il contesto gira sul telefono (Transformers.js + multilingual-e5-small):
// niente servizi a pagamento, e la descrizione scritta dall'utente non lascia il dispositivo.

import * as Lx from "./lang.js";
import { FIELDS, FIELD_KEYS, fieldOf, ALL_CATS, catFor } from "./fields.js";
const TJS = Lx.TJS;
const MODEL = "Xenova/multilingual-e5-small";
const KEY = "nf-app-v1";
// Nell'app Android i dati aggiornati ogni mattina arrivano da qui; quelli dentro l'app servono se non c'è rete.
const NATIVE = !!window.Capacitor?.isNativePlatform?.();
const REMOTE = "https://raw.githubusercontent.com/G1thub123-pippo/News-finder/main/docs/data/";
async function getData(name) {
  if (NATIVE) {
    try { const r = await fetch(REMOTE + name + "?t=" + Math.floor(Date.now() / 36e5)); if (r.ok) return await r.json(); } catch { /* senza rete: uso i dati inclusi */ }
  }
  const r = await fetch("data/" + name, { cache: "no-cache" });
  if (!r.ok) throw new Error(name);
  return r.json();
}

const CATS = [["all", "Tutte"], ["trial", "Trial aperti"], ["stim", "Stimolazione"], ["exo", "Esoscheletri e robot"], ["cell", "Cellule staminali"],
  ["drug", "Farmaci e biomateriali"], ["bci", "Interfacce cervello-computer"], ["riab", "Riabilitazione"], ...ALL_CATS, ["altro", "Altro"]];
const CAT = Object.fromEntries(CATS);
const EV = { a: ["ev-a", "Disponibile"], t: ["ev-t", "Trial aperto"], b: ["ev-b", "Studio sull'uomo"], r: ["ev-r", "Revisione"], c: ["ev-c", "Laboratorio"], n: ["ev-n", "Notizia"] };

const $ = (i) => document.getElementById(i);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const okUrl = (u) => typeof u === "string" && /^https:\/\//.test(u);
const fmt = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ""); return m ? new Date(+m[1], m[2] - 1, +m[3]).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" }) : ""; };
const slug = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "argomento";

// ---------------------------------------------------------------- state (solo su questo dispositivo)
const base = { del: [], arch: [], read: [], open: [], deep: [], topics: {}, local: [], hidden: [], tr: {}, orig: {}, lang: "it" };
let S;
try { S = Object.assign(structuredClone(base), JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { S = structuredClone(base); }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* pieno o non disponibile */ } };
const toggle = (arr, id) => { const i = arr.indexOf(id); i < 0 ? arr.push(id) : arr.splice(i, 1); };

let INDEX = [];
const DOCS = {};
let cur = null; // {meta, doc, st}
let shareOpen = null; // notizia con il menu Condividi aperto
let cat = "all", view = "news", country = "all", sort = "date", busy = false, lastUndo = null;

const KIND = { studio: "studi", trial: "trial", notizia: "notizie" };
const defaultSources = (meta) => meta?.sources ? { ...meta.sources } : { notizie: true, video: true, studi: !!meta?.medical, trial: !!meta?.medical };
const COUNTRY = { Italy: "Italia", "United States": "Stati Uniti", "United Kingdom": "Regno Unito", France: "Francia", Germany: "Germania", Spain: "Spagna", Switzerland: "Svizzera", Japan: "Giappone", Canada: "Canada", Australia: "Australia", China: "Cina", India: "India" };
let TRUSTED = null;
const FLD = (st) => FIELDS[st?.field] || null;
const inField = (d, st) => { d = (d || "").toLowerCase().replace(/^www\./, ""); return (FLD(st)?.domains || []).some((t) => d === t || d.endsWith("." + t)); };
const trusted = (d) => { d = (d || "").toLowerCase().replace(/^www\./, ""); return (TRUSTED || []).some((t) => d === t || d.endsWith("." + t)); };

function tState(id, meta) {
  const st = (S.topics[id] ??= {});
  st.src ??= defaultSources(meta);
  st.kw ??= [...(meta?.keywords || [])];
  st.desc ??= "";
  st.found ??= [];
  st.field ??= fieldOf(meta);
  st.name ??= meta?.name || "";
  return st;
}

// ---------------------------------------------------------------- vectors
function unpack(b64) {
  const bin = atob(b64), v = new Float32Array(bin.length);
  let n = 0;
  for (let i = 0; i < bin.length; i++) { let x = bin.charCodeAt(i); if (x > 127) x -= 256; v[i] = x / 127; n += v[i] * v[i]; }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
function packF(v) { let s = ""; for (const x of v) s += String.fromCharCode((Math.max(-127, Math.min(127, Math.round(x * 127))) + 256) % 256); return btoa(s); }
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const vecCache = new Map();
const vecOf = (it) => { if (!it.e) return null; if (!vecCache.has(it.id)) vecCache.set(it.id, unpack(it.e)); return vecCache.get(it.id); };

// ---------------------------------------------------------------- engine (sul telefono)
let extractor = null;
async function engine(onProgress) {
  if (extractor) return extractor;
  const { pipeline, env } = await import(TJS);
  env.allowLocalModels = false;
  const files = {};
  extractor = await pipeline("feature-extraction", MODEL, {
    dtype: "q8",
    progress_callback: (p) => {
      if (p.status === "progress" && p.total) { files[p.file] = [p.loaded, p.total]; const l = Object.values(files).reduce((a, b) => a + b[0], 0), t = Object.values(files).reduce((a, b) => a + b[1], 0); onProgress?.(l, t); }
    },
  });
  return extractor;
}
async function embedTexts(texts) {
  const ex = await engine();
  const out = await ex(texts, { pooling: "mean", normalize: true });
  const dim = out.dims[out.dims.length - 1];
  return texts.map((_, i) => out.data.slice(i * dim, (i + 1) * dim));
}

function splitDesc(d) {
  return d.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 10).slice(0, 10);
}

function kwHits(it, kws) {
  const t = [it.title, it.title_orig, it.sum, it.sum_orig, (it.tags || []).join(" ")].join(" ").toLowerCase();
  return kws.filter((k) => k && t.includes(k.toLowerCase()));
}

// ---------------------------------------------------------------- pertinenza
const nrm = (x) => (x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
// una parola chiave "c'è" se ci sono tutte le sue parole (anche al plurale o con altra desinenza)
function hasTerm(text, k) {
  const ws = nrm(k).split(/[^a-z0-9]+/).filter((w) => w.length >= 3).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)).map((w) => (w.length > 5 ? w.slice(0, Math.max(5, w.length - 3)) : w));
  return ws.length > 0 && ws.every((w) => text.includes(w));
}
const topicTerms = (st) => [...new Set([...(st.kw || []), ...(st.kwEn || []), st.name].filter(Boolean))];
function kwScore(it, terms, field) {
  const t = nrm((it.title_orig || "") + " " + it.title), b = nrm([it.sum, it.sum_orig, (it.tags || []).join(" ")].join(" "));
  const tm = terms.filter((k) => hasTerm(t, k)).length, bm = terms.filter((k) => !hasTerm(t, k) && hasTerm(b, k)).length;
  const fc = FIELDS[field]?.ctx, ctxHit = fc && tm + bm > 0 && [...fc.it, ...fc.en].some((w) => hasTerm(t + " " + b, w));
  return { k: Math.min(1, 0.5 * tm + 0.25 * bm + (ctxHit ? 0.15 : 0)), n: tm + bm };
}
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// calcola pertinenza e collegamenti usando i vettori salvati (non serve scaricare di nuovo il motore)
function rank(doc, st) {
  st.rel = {};
  // senza contesto scritto si usa il vettore del tema calcolato dalla ricerca del mattino
  const q = st.qv ? unpack(st.qv) : doc?.topic?.qv ? unpack(doc.topic.qv) : null, sv = st.qv ? (st.sv || []).map(unpack) : [];
  const items = allItems(doc, st);
  const terms = topicTerms(st);
  // percentuale di pertinenza: significato (se il motore ha letto il contesto) + parole chiave presenti
  const raw = items.map((it) => {
    const v = vecOf(it), hits = kwHits(it, st.kw), ks = kwScore(it, terms, st.field);
    let sem = null, best = -1, bs = -1;
    if (q && v) {
      const s0 = dot(q, v);
      sv.forEach((x, k) => { const d = dot(x, v); if (d > bs) { bs = d; best = k; } });
      sem = clamp01((0.6 * s0 + 0.4 * (best >= 0 ? bs : s0) - 0.77) / 0.08);
    }
    const p = Math.round(100 * (sem == null ? ks.k : 0.75 * sem + 0.25 * ks.k));
    return { it, s: p, best, hits };
  });
  raw.forEach((r) => { st.rel[r.it.id] = { punteggio: r.s, frase: r.best >= 0 ? st.sents?.[r.best] || "" : "", hits: r.hits }; });
  if (!st.qv) return;
  // riepilogo per "Cosa ha capito l'app"
  const top = raw.slice().sort((a, b) => b.s - a.s);
  const top15 = top.slice(0, 15);
  const per = st.sents.map((s, k) => ({ s, n: top.filter((r) => r.best === k && st.rel[r.it.id].punteggio >= 55).length }));
  const cats = {};
  top15.forEach((r) => { const c = r.it.kind === "trial" ? "trial" : r.it.cat; cats[c] = (cats[c] || 0) + 1; });
  const tags = {};
  top15.forEach((r) => (r.it.tags || []).forEach((t) => { if (t.length < 40 && !st.kw.some((k) => k.toLowerCase() === t.toLowerCase())) tags[t] = (tags[t] || 0) + 1; }));
  const avgEv = {};
  raw.forEach((r) => { (avgEv[r.it.ev] ??= []).push(st.rel[r.it.id].punteggio); });
  const weak = Object.entries(avgEv).filter(([, a]) => a.length >= 3).map(([e, a]) => [e, a.reduce((x, y) => x + y, 0) / a.length]).sort((a, b) => a[1] - b[1])[0];
  st.ctx = {
    per, cats: Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 4),
    tags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]),
    weak: weak ? EV[weak[0]]?.[1] : "", total: items.length,
  };
}

async function understand() {
  const st = cur.st;
  st.desc = $("desc").value.trim();
  save();
  if (!st.desc) { $("aiState").textContent = "Scrivi prima qualche riga nel contesto."; return; }
  setBusy(true, "L'app sta capendo il contesto", "an");
  try {
    await engine((l, t) => { $("bStep").textContent = `Scarico il motore di comprensione: ${Math.round(l / 1048576)} di ${Math.round(t / 1048576)} MB`; });
    $("bStep").textContent = "Leggo la descrizione…";
    st.sents = splitDesc(st.desc);
    if (!st.sents.length) st.sents = [st.desc];
    const fl = FIELDS[st.field]?.label ? `Campo: ${FIELDS[st.field].label}. ` : "";
    const vecs = await embedTexts(["query: " + fl + st.desc, ...st.sents.map((s) => "query: " + fl + s)]);
    st.qv = packF(vecs[0]);
    st.sv = vecs.slice(1).map(packF);
    $("bStep").textContent = "Estraggo i concetti chiave da quello che hai scritto…";
    await interpret(st);
    $("bStep").textContent = "Collego le notizie al tuo contesto…";
    await ensureVectors();
    rank(cur.doc, st);
    sort = "rel";
    save();
    setBusy(false, "Fatto. In Notizie l'ordine è ora per pertinenza.");
    render();
  } catch (e) {
    console.error(e);
    setBusy(false, "Non è riuscito a caricare il motore. Controlla la connessione e riprova.");
  }
}

// ---------------------------------------------------------------- interpretazione della descrizione (tutto sul telefono)
const STOP_IT = new Set(("a ad al alla alle agli ai allo anche ancora avere aveva ben che chi ci come con cosa cui da dal dalla dalle dai degli dei del della delle dello di dove e è ed era essere fa fare gli ha hanno ho i il in io la le lei lo loro lui ma me mi mia mio molto ne nei nel nella nelle negli no noi non o per perché più poi può qua quale quali quando quanto quella quelle quelli quello questa queste questi questo se sei si sia siamo sono sta stato su sua sue suo suoi sul sulla tra tu tua tuo un una uno vorrei voglio cerco cerca cercare trovare sapere informazioni notizie novità qualcosa ogni tutto tutti tutte mio mia miei mie nostro nostra vuole serve servono possono potrebbe essere stati usare uso fare avere andare anni anno mesi mese giorni oggi ora già sempre dopo prima tre due quattro cinque dieci mio fratello sorella padre madre figlio figlia marito moglie amico persona " +
  "the and of to in is that for with on are this from by be or an a as at it").split(" "));
function phrases(desc) {
  const out = new Map();
  for (const sent of desc.toLowerCase().split(/[.!?;:\n,()]+/)) {
    const w = sent.split(/[^a-zà-ÿ0-9'-]+/i).map((x) => x.replace(/^[a-z]+'/i, "")).filter(Boolean);
    for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= w.length; i++) {
      const g = w.slice(i, i + n);
      if (STOP_IT.has(g[0]) || STOP_IT.has(g[n - 1]) || g.some((x) => x.length < 2)) continue;
      if (n === 3 && !/^(di|del|della|dei|delle|da|a|per|in|e|of|for|and)$/.test(g[1]) && STOP_IT.has(g[1])) continue;
      if (n === 1 && (g[0].length < 4 || /^\d+$/.test(g[0]))) continue;
      out.set(g.join(" "), n);
    }
  }
  return [...out.entries()].slice(0, 150);
}
// sceglie i concetti più vicini al significato complessivo, li collega alle parole delle notizie
// e (se c'è il dizionario italiano → inglese) li traduce per cercare anche nelle fonti internazionali
async function interpret(st) {
  const cand = phrases(st.desc);
  if (!cand.length) { st.interp = null; return; }
  const q = unpack(st.qv);
  const vecs = await embedTexts(cand.map(([p]) => "query: " + p));
  const sc = cand.map(([p, n], k) => ({ p, n, v: vecs[k], s: dot(q, vecs[k]) + (n > 1 ? 0.015 : 0) })).sort((a, b) => b.s - a.s);
  const pick = [];
  for (const c of sc) {
    if (pick.length >= 6) break;
    if (pick.some((x) => x.p.includes(c.p) || c.p.includes(x.p) || dot(x.v, c.v) > 0.93)) continue;
    pick.push(c);
  }
  // parole già usate dalle notizie che hanno lo stesso significato
  const tags = {};
  (cur.doc?.items || []).forEach((i) => (i.tags || []).forEach((t) => { if (t.length > 2 && t.length < 40) tags[t] = (tags[t] || 0) + 1; }));
  const vocab = Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 120).map((x) => x[0]);
  const linked = [];
  if (vocab.length) {
    const tv = await embedTexts(vocab.map((t) => "query: " + t));
    pick.forEach((c) => {
      let best = -1, bi = -1;
      tv.forEach((v, k) => { const d = dot(c.v, v); if (d > best) { best = d; bi = k; } });
      if (best > 0.86 && !linked.includes(vocab[bi]) && !pick.some((x) => x.p === vocab[bi].toLowerCase())) linked.push(vocab[bi]);
    });
  }
  let en = [];
  if (Lx.canTranslate("it", "en")) {
    try { $("bStep").textContent = "Traduco i concetti in inglese per cercare in tutto il mondo…"; en = (await Lx.translate(pick.map((c) => c.p), "it", "en")).map((x) => x.replace(/[.!?]+$/, "").trim()).filter(Boolean); } catch (e) { console.warn(e); }
  }
  st.interp = { it: pick.map((c) => c.p), en: [...new Set(en.concat(linked.filter((t) => Lx.detectLang(t) === "en")))].slice(0, 8), tags: linked };
}

// notizie trovate dal telefono (senza vettore precalcolato): calcola il vettore qui
async function ensureVectors() {
  const need = allItems(cur.doc, cur.st).filter((i) => !i.e);
  if (!need.length) return;
  const vecs = await embedTexts(need.map((i) => "passage: " + [i.title_orig || i.title, i.sum_orig || i.sum].join(". ")));
  need.forEach((i, k) => { i.e = packF(vecs[k]); });
  save();
}

// ---------------------------------------------------------------- ricerca dal telefono
async function liveSearch(ctx) {
  const st = ctx.st, meta = ctx.meta;
  const terms = (st.kw.length ? st.kw : [meta.name]).slice(0, 8);
  const ip = st.interp || { it: [], en: [] };
  const used = [...new Set([...ip.it, ...ip.en])];
  const since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const qt = (a) => "(" + a.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ") + ")";
  const tail = ` AND SRC:MED AND FIRST_PDATE:[${since} TO ${new Date().toISOString().slice(0, 10)}]`;
  const q = qt(terms) + tail;
  const qCtx = ip.en.length ? qt(terms) + " AND " + qt(ip.en) + tail : null;
  const known = new Set(allItems(ctx.doc, st).map((i) => i.id));
  const out = [];
  const errors = [];
  if (st.src.notizie) {
    $("bStep").textContent = "Cerco notizie da fonti autorevoli…";
    try {
      if (!TRUSTED) TRUSTED = (await getData("sources.json")).trusted_news_domains;
      const gt = topicTerms(st).filter((t) => t.length > 3).slice(0, 10);
      const orq = (a) => "(" + a.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ") + ")";
      const F0 = FLD(st), anchors = F0 ? [...F0.ctx.it, ...F0.ctx.en].filter((t) => t.length > 2).slice(0, 12) : [];
      const gd = async (qq) => (await (await fetch("https://api.gdeltproject.org/api/v2/doc/doc?" + new URLSearchParams({ query: qq + " (sourcelang:italian OR sourcelang:english)", mode: "artlist", format: "json", maxrecords: "75", timespan: "3months", sort: "datedesc" }))).json()).articles || [];
      // prima si cerca dentro il campo scelto (parole chiave + parole del settore), poi, se trova poco, solo con le parole chiave
      let arts = await gd(orq(gt) + (anchors.length ? " " + orq(anchors) : ""));
      if (anchors.length && arts.filter((a) => trusted(a.domain) || inField(a.domain, st)).length < 3) {
        $("bStep").textContent = "Allargo un po' la ricerca…";
        await new Promise((r) => setTimeout(r, 5500)); // il servizio accetta una richiesta ogni 5 secondi
        try { arts = arts.concat(await gd(orq(gt))); } catch { /* tengo quello che ho */ }
      }
      for (const a of arts) {
        if (!(trusted(a.domain) || inField(a.domain, st)) || !okUrl(a.url)) continue;
        const id = "news-" + a.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 70);
        if (known.has(id) || out.some((o) => o.id === id)) continue;
        const d = /^(\d{4})(\d{2})(\d{2})/.exec(a.seendate || "");
        const c = COUNTRY[a.sourcecountry] || a.sourcecountry || "";
        out.push({ id, kind: "notizia", found: true, date: d ? `${d[1]}-${d[2]}-${d[3]}` : "", cat: catOf(a.title.toLowerCase(), st.field), ev: "n", country: c, countries: c ? [c] : [],
          title: a.title, sum: "", lang: a.language === "Italian" ? "it" : "en", you: "Notizia da una fonte autorevole. Apri il sito per leggere tutti i dettagli.",
          url: a.url, site: a.domain, orig: a.domain, people: [], refs: [], contacts: [], tags: [] });
      }
    } catch (e) { errors.push("notizie"); console.warn(e); }
  }
  const studyKind = FLD(st) ? FLD(st).studi : "pmc";
  if (st.src.studi && studyKind === "arxiv") { $("bStep").textContent = "Cerco tra gli articoli scientifici (arXiv)…";
    try {
      const F1 = FLD(st), tq = [...new Set([...(st.kwEn || []), ...st.kw])].slice(0, 6).map((t) => `all:"${t.replace(/"/g, "")}"`).join(" OR ");
      const sq = `(${tq})` + (F1.arxivCat && F1.arxivCat.includes(".") ? ` AND cat:${F1.arxivCat}` : "");
      const r = await fetch("https://export.arxiv.org/api/query?" + new URLSearchParams({ search_query: sq, sortBy: "submittedDate", sortOrder: "descending", max_results: "20" }));
      const x = new DOMParser().parseFromString(await r.text(), "application/xml");
      for (const e of x.getElementsByTagName("entry")) {
        const g = (n) => e.getElementsByTagName(n)[0]?.textContent?.replace(/\s+/g, " ").trim() || "";
        const aid = g("id"), id = "arxiv-" + aid.split("/abs/").pop();
        if (!aid || known.has(id)) continue;
        const abs = g("summary");
        out.push({ id, kind: "studio", found: true, date: g("published").slice(0, 10), cat: catOf((g("title") + " " + abs).toLowerCase(), st.field), ev: "r", country: "", countries: [],
          title: g("title"), sum: abs.slice(0, 420) + (abs.length > 420 ? "…" : ""), lang: "en", you: "Articolo scientifico appena pubblicato su arXiv (non ancora revisionato da altri esperti).",
          url: aid.replace(/^http:/, "https:"), site: "arXiv", orig: "arXiv", people: [...e.getElementsByTagName("author")].slice(0, 4).map((a) => a.textContent.trim()), refs: [], contacts: [], tags: [] });
      }
    } catch (e) { errors.push("articoli"); console.warn(e); }
  }
  if (st.src.studi && studyKind === "pmc") { $("bStep").textContent = "Cerco tra gli articoli scientifici…";
  try {
    const pmc = async (query) => (await (await fetch("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + new URLSearchParams({ query, format: "json", resultType: "core", pageSize: "25", sort: "FIRST_PDATE desc" }))).json());
    let j = qCtx ? await pmc(qCtx) : null;
    if (!j?.resultList?.result?.length) j = await pmc(q);
    for (const x of j.resultList?.result || []) {
      const id = "pmc-" + x.id;
      if (known.has(id) || !x.title || !x.abstractText) continue;
      const pt = (x.pubTypeList?.pubType || []).join(" ").toLowerCase();
      const mesh = (x.meshHeadingList?.meshHeading || []).map((m) => m.descriptorName);
      const low = (x.title + " " + x.abstractText).toLowerCase();
      const ev = /review|meta-analysis/.test(pt) ? "r" : /\b(mice|mouse|rats?|murine|in vitro|organoids?)\b/.test(low) && !mesh.includes("Humans") ? "c" : "b";
      const abs = x.abstractText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      out.push({ id, kind: "studio", found: true, date: (x.firstPublicationDate || "").slice(0, 10), cat: catOf(low, st.field), ev, country: "", countries: [],
        title: x.title.replace(/<[^>]+>/g, "").replace(/\.$/, ""), sum: abs.slice(0, 420) + (abs.length > 420 ? "…" : ""), lang: "en",
        you: "Trovato ora dal telefono: titolo e sintesi sono in inglese. La ricerca di domani mattina lo tradurrà in italiano.",
        url: x.doi ? "https://doi.org/" + x.doi : `https://europepmc.org/article/MED/${x.id}`, site: "Articolo scientifico", orig: x.journalInfo?.journal?.title || "",
        people: [], refs: x.pmid ? [["Scheda PubMed", `https://pubmed.ncbi.nlm.nih.gov/${x.pmid}/`]] : [], contacts: [], tags: (x.keywordList?.keyword || []).slice(0, 8) });
    }
  } catch (e) { errors.push("articoli"); console.warn(e); }
  }
  if (st.src.trial && (!FLD(st) || FLD(st).trial)) { $("bStep").textContent = "Cerco trial clinici aperti…";
  try {
    const cond = meta.trial_condition || terms[0];
    const r = await fetch("https://clinicaltrials.gov/api/v2/studies?" + new URLSearchParams({ "query.term": (ip.en.length ? ip.en.slice(0, 4) : terms.slice(0, 4)).join(" OR "), ...(meta.trial_condition ? { "query.cond": cond } : {}), "filter.overallStatus": "RECRUITING,NOT_YET_RECRUITING", sort: "LastUpdatePostDate:desc", pageSize: "15", format: "json" }));
    const j = await r.json();
    for (const s of j.studies || []) {
      const p = s.protocolSection || {}, nct = p.identificationModule?.nctId, id = "nct-" + nct;
      if (!nct || known.has(id)) continue;
      const locs = p.contactsLocationsModule?.locations || [];
      const countries = [...new Set(locs.map((l) => l.country === "Italy" ? "Italia" : l.country).filter(Boolean))];
      out.push({ id, kind: "trial", found: true, date: (p.statusModule?.lastUpdatePostDateStruct?.date || "").slice(0, 10), cat: "altro", ev: "t",
        country: countries.includes("Italia") ? "Italia" : countries[0] || "", countries, title: p.identificationModule.briefTitle,
        sum: (p.descriptionModule?.briefSummary || "").slice(0, 400), lang: "en", url: `https://clinicaltrials.gov/study/${nct}`, site: "ClinicalTrials.gov", orig: "Registro trial " + nct,
        you: "Studio clinico che cerca partecipanti. Leggi i criteri nella scheda e parlane con il tuo medico.",
        people: [], refs: [], contacts: (p.contactsLocationsModule?.centralContacts || []).filter((c) => c.email).map((c) => ["Contatto dello studio: " + (c.name || ""), c.email]), tags: [] });
    }
  } catch (e) { errors.push("trial"); console.warn(e); }
  }
  // scarta i risultati che non contengono nessuna parola chiave dell'argomento
  const tt = topicTerms(st), n0 = out.length;
  const kept = tt.length ? out.filter((i) => kwScore(i, tt, st.field).n > 0) : out;
  return { out: kept, errors, used, dropped: n0 - kept.length };
}
function catOf(t, field) {
  const fc = catFor(field, t);
  if (fc) return fc;
  const rx = [["bci", /brain[- ]computer|\bbci\b|neuroprosthe/], ["stim", /stimulat|neuromodulat|epidural|transcutaneous/], ["exo", /exoskelet|robot/], ["cell", /stem cell|ipsc|cell therap|transplant/], ["drug", /antibod|drug|molecul|peptide|inhibitor|hydrogel|scaffold/], ["riab", /rehabilit|training|exercise|gait/]];
  return (rx.find(([, r]) => r.test(t)) || ["altro"])[0];
}

const UA = { "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36", Accept: "text/html,application/xhtml+xml", "Accept-Language": "it,en;q=0.8" };
async function preview(i) {
  try {
    const r = await fetch(i.url, { headers: UA });
    if (!r.ok) return;
    const html = await r.text();
    const d = new DOMParser().parseFromString(html, "text/html");
    const desc = (d.querySelector('meta[property="og:description"]')?.content || d.querySelector('meta[name="description"]')?.content || "").replace(/\s+/g, " ").trim();
    const art = Lx.extractArticle(html);
    let t = desc;
    for (const p of art.paras.filter((p) => p.length > 80 && !/cookie|abbonati|subscribe|newsletter/i.test(p))) { if (t.length > 500) break; if (!t.includes(p.slice(0, 60))) t = (t + "\n\n" + p).trim(); }
    if (t) { i.sum = t.slice(0, 900); i.you = "Notizia da una fonte autorevole. Tocca Leggi tutta la notizia per l'articolo completo."; }
  } catch { /* il sito non si lascia leggere: resta il titolo */ }
}
// video: canali ufficiali del campo (indirizzo del canale ricordato sul telefono), tenuti solo se parlano dell'argomento
const YTK = "nf-ytids";
async function videosFor(ctx) {
  const st = ctx.st, F = FLD(st);
  const handles = F?.yt || [];
  if (!handles.length) return;
  const ids = JSON.parse(localStorage.getItem(YTK) || "{}");
  const tt = topicTerms(st), have = new Set([...(ctx.doc?.videos || []), ...(st.vids || [])].map((v) => v.id));
  const out = [];
  for (const h of handles) {
    try {
      if (ids[h] === undefined) {
        const page = await (await fetch(`https://www.youtube.com/@${h}`, { headers: UA })).text();
        ids[h] = /"(?:externalId|channelId)":"(UC[\w-]{22})"/.exec(page)?.[1] || "";
        localStorage.setItem(YTK, JSON.stringify(ids));
      }
      if (!ids[h]) continue;
      const x = new DOMParser().parseFromString(await (await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${ids[h]}`)).text(), "application/xml");
      const by = x.querySelector("feed > title")?.textContent || h;
      for (const e of x.getElementsByTagName("entry")) {
        const vid = e.getElementsByTagName("yt:videoId")[0]?.textContent || e.querySelector("id")?.textContent.split(":").pop();
        const title = e.querySelector("title")?.textContent || "", about = (e.getElementsByTagName("media:description")[0]?.textContent || "").replace(/\s+/g, " ").slice(0, 220);
        const v = { id: "yt-" + vid, title_orig: title, title, by, date: (e.querySelector("published")?.textContent || "").slice(0, 10), kind: "Video", about, url: `https://www.youtube.com/watch?v=${vid}`, thumb: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`, found: true };
        if (!vid || have.has(v.id) || !kwScore({ title, sum: about }, tt, st.field).n) continue;
        have.add(v.id); out.push(v);
      }
    } catch (x) { console.warn("video", h, x); }
  }
  if (out.length && Lx.canTranslate("en", S.lang) && S.lang !== "en") {
    try { const tr = await Lx.translate(out.map((v) => v.title_orig), Lx.detectLang(out.map((v) => v.title_orig).join(" ")), S.lang); out.forEach((v, k) => { v.title = tr[k] || v.title; }); } catch { /* resta il titolo originale */ }
  }
  st.vids = out.concat(st.vids || []).slice(0, 40);
}

// ricerca completa di un argomento: parole chiave in inglese, fonti, pulizia, traduzione
async function refreshTopic(ctx, step = () => {}) {
  const st = ctx.st;
  const key = st.kw.join("|");
  if (st.kwEnKey !== key && st.kw.length && Lx.canTranslate("it", "en")) {
    step("Traduco le parole chiave in inglese…");
    try { st.kwEn = (await Lx.translate(st.kw, "it", "en")).map((x) => x.replace(/[.!?]+$/, "").trim()).filter((x) => x && x.length < 60); st.kwEnKey = key; } catch (x) { console.warn(x); }
  }
  const res = await liveSearch(ctx);
  // toglie anche le notizie fuori tema trovate nelle ricerche precedenti
  const tt = topicTerms(st);
  if (tt.length) st.found = st.found.filter((i) => kwScore(i, tt, st.field).n > 0);
  st.found = res.out.concat(st.found).slice(0, 80);
  // anteprima del testo: il telefono apre le pagine delle notizie nuove e ne prende l'inizio
  const noSum = res.out.filter((i) => i.kind === "notizia" && !i.sum).slice(0, 15);
  for (let k = 0; k < noSum.length; k++) {
    step(`Leggo le notizie trovate: ${k + 1} di ${noSum.length}`);
    await preview(noSum[k]);
  }
  // video dai canali ufficiali del campo
  if (st.src.video !== false) { step("Cerco video dai canali ufficiali…"); try { await videosFor(ctx); } catch (x) { console.warn(x); } }
  // le notizie nuove arrivano già nella lingua scelta
  const toTr = res.out.filter((i) => needsTr(i) && Lx.canTranslate(langOf(i), S.lang));
  for (let k = 0; k < toTr.length; k++) {
    step(`Traduco le notizie trovate: ${k + 1} di ${toTr.length}`);
    try { await translateItem(toTr[k]); } catch (x) { console.warn(x); break; }
  }
  st.lastRun = new Date().toISOString(); st.lastNew = res.out.length;
  save(); updLabel();
  return res;
}

async function searchNow() {
  if (busy || !cur) return;
  if (autoRun) { $("aiState").textContent = "Sto già aggiornando da solo i tuoi argomenti: riprova fra qualche secondo."; return; }
  setBusy(true, "Ricerca in corso: può volerci qualche secondo", "se");
  try {
    const { out, errors, used, dropped } = await refreshTopic(cur, (m) => { $("bStep").textContent = m; });
    const noDict = out.some((i) => needsTr(i));
    if (cur.st.qv && out.length) {
      $("bStep").textContent = "Collego le notizie al tuo contesto…";
      try { await engine(); await ensureVectors(); } catch { /* senza motore: si ordina per parole chiave */ }
    }
    rank(cur.doc, cur.st);
    save();
    const msg = (used.length ? `Ho cercato con: ${used.slice(0, 6).join(", ")}. ` : "") + (out.length ? (out.length === 1 ? 'Trovata 1 nuova notizia, segnata "Trovata ora".' : `Trovate ${out.length} nuove notizie, segnate "Trovata ora".`) : "Nessuna novità rispetto alla ricerca di stamattina.");
    setBusy(false, msg + (dropped ? ` Scartati ${dropped} risultati fuori tema.` : "") + (errors.length ? ` Alcune fonti non hanno risposto (${errors.join(", ")}).` : "") + (noDict ? " Per averle in italiano scarica il dizionario inglese → italiano in Home → Impostazioni." : ""));
    render();
  } catch (e) {
    console.error(e);
    setBusy(false, "La ricerca non è riuscita. Riprova tra poco.");
  }
}

// ogni giorno, alla prima apertura dell'app (dalle 5 in poi), aggiorna da sola gli argomenti creati sul telefono.
// Restano sul telefono: non vengono mandati a nessun server.
let autoRun = false;
async function autoRefresh() {
  if (autoRun || busy || !navigator.onLine) return;
  const now = new Date(), today = now.toLocaleDateString("sv");
  if (now.getHours() < 5) return;
  // tutti gli argomenti: quelli creati sul telefono e quelli della ricerca automatica (es. Lesione spinale)
  const all = INDEX.filter((t) => !S.hidden.includes(t.id)).concat(S.local);
  const todo = all.map((m) => ({ meta: m, st: tState(m.id, m) })).filter(({ st }) => (st.kw.length || st.name) && (!st.lastRun || new Date(st.lastRun).toLocaleDateString("sv") !== today));
  if (!todo.length) return;
  autoRun = true;
  let tot = 0;
  try {
    // ricerca completa: con il Wi-Fi scarica da solo il dizionario per leggere in italiano
    const need = Lx.neededFor(S.lang).filter((p) => p.startsWith("en-") && !Lx.hasDict(p));
    if (need.length && navigator.connection?.type === "wifi") {
      $("autoUpd").hidden = false;
      try { await Lx.loadDict(need[0], (l, t) => { $("autoUpd").innerHTML = SPIN + `Scarico il dizionario ${esc(Lx.pairName(need[0]))} (solo col Wi-Fi): ${Math.round(l / 1048576)} di ${Math.round(t / 1048576)} MB`; }); } catch (x) { console.warn(x); }
    }
    for (let k = 0; k < todo.length; k++) {
      const { meta, st } = todo[k];
      $("autoUpd").hidden = false;
      $("autoUpd").innerHTML = SPIN + `Aggiorno i tuoi argomenti: ${esc(meta.name)} (${k + 1} di ${todo.length})`;
      let doc = null;
      if (INDEX.some((t) => t.id === meta.id)) { try { doc = await loadDoc(meta.id); } catch { /* senza i dati del mattino cerco lo stesso */ } }
      try { tot += (await refreshTopic({ meta: { ...meta, ...(doc?.topic || {}) }, doc, st })).out.length; } catch (x) { console.warn(x); }
      if (cur?.meta?.id === meta.id) { rank(cur.doc, cur.st); render(); }
      if (k < todo.length - 1) await new Promise((r) => setTimeout(r, 6000)); // il servizio delle notizie accetta una richiesta ogni 5 secondi
    }
  } finally {
    autoRun = false;
    $("autoUpd").hidden = true;
    if (!cur && $("vHome") && !$("vHome").hidden) home();
    toast(tot ? `Aggiornati i tuoi argomenti: ${tot} ${tot === 1 ? "nuova notizia" : "nuove notizie"}` : "I tuoi argomenti sono aggiornati: nessuna novità", null);
  }
}

// ---------------------------------------------------------------- data
async function loadIndex() {
  try { INDEX = await getData("index.json"); } catch { INDEX = []; }
  updLabel();
}
// data dell'ultima ricerca: la più recente tra quella del mattino (GitHub) e quelle fatte dal telefono
function updLabel() {
  const ts = INDEX.map((t) => t.updated).concat(Object.values(S.topics).map((t) => t.lastRun)).filter(Boolean).map((d) => new Date(d).getTime()).filter((x) => !isNaN(x));
  const when = ts.length ? new Date(Math.max(...ts)).toLocaleString("it-IT", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
  $("upd").textContent = when ? "Ultima ricerca: " + when : "";
  $("fUpd").textContent = when ? `Le notizie si aggiornano ogni giorno. Ultimo aggiornamento: ${when}.` : "";
}
async function loadDoc(id) {
  if (DOCS[id]) return DOCS[id];
  DOCS[id] = await getData(`${encodeURIComponent(id)}.json`);
  return DOCS[id];
}
const metaOf = (id) => (S.hidden.includes(id) ? null : INDEX.find((t) => t.id === id)) || S.local.find((t) => t.id === id);
const allItems = (doc, st) => (doc?.items || []).concat((st.found || []).filter((f) => !(doc?.items || []).some((i) => i.id === f.id)))
  .filter((i) => st.src?.[KIND[i.kind] || "notizie"] !== false);
const live = (doc, st) => allItems(doc, st).filter((i) => !S.del.includes(i.id) && !S.arch.includes(i.id));

// ---------------------------------------------------------------- render
function home() {
  const all = INDEX.filter((t) => !S.hidden.includes(t.id)).map((t) => ({ ...t, server: true })).concat(S.local);
  $("topics").innerHTML = all.map((t) => {
    const st = tState(t.id, t);
    return `<a class="topic" href="#${esc(t.id)}">
<span class="new">${t.server ? esc(t.count) + " notizie · " + esc(t.videos) + " video" : "Argomento tuo"}</span>
<h2>${esc(t.name)}</h2>
${st.desc ? `<div class="note">${esc(st.desc.length > 140 ? st.desc.slice(0, 140) + "…" : st.desc)}</div>` : ""}
<div class="kws">${esc(st.kw.join(" · ") || "Nessuna parola chiave")}</div>
<div class="note">${st.lastRun ? `Aggiornato ${new Date(st.lastRun).toLocaleString("it-IT", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}${st.lastNew ? ` · ${st.lastNew} ${st.lastNew === 1 ? "nuova" : "nuove"}` : ""}` : t.latest ? "Ultima novità: " + fmt(t.latest) : t.server ? "" : st.lastRun ? `Aggiornato ${new Date(st.lastRun).toLocaleString("it-IT", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}${st.lastNew ? ` · ${st.lastNew} ${st.lastNew === 1 ? "nuova" : "nuove"}` : ""}` : "Si aggiorna da solo ogni giorno all'apertura dell'app"}</div></a>`;
  }).join("") + `<div class="topic add"><h2>Nuovo argomento</h2><form id="newT"><input id="ntName" placeholder="Nome, es. Sclerosi multipla" aria-label="Nome dell'argomento" required><textarea id="ntDesc" rows="3" placeholder="Descrivi la situazione e cosa cerchi" aria-label="Descrizione"></textarea><input id="ntKw" placeholder="Parole chiave separate da virgola (meglio anche in inglese)" aria-label="Parole chiave"><label class="note" for="ntType">Campo</label><select id="ntType" aria-label="Campo dell'argomento" required><option value="">Scegli il campo…</option>${FIELD_KEYS.map((k) => `<option value="${k}">${esc(FIELDS[k].label)}</option>`).join("")}<option value="altro">Altro / generale</option></select><button class="btn pri" type="submit">Crea argomento</button></form>
<p class="note">I tuoi argomenti si aggiornano da soli ogni giorno, la prima volta che apri l'app, e restano solo su questo telefono. Puoi sempre premere Cerca novità adesso.</p></div>`;
}

function kw() {
  const st = cur.st;
  $("kw").innerHTML = st.kw.map((k, i) => `<span class="chip">${esc(k)}<button type="button" data-k="${i}" aria-label="Togli ${esc(k)}">×</button></span>`).join("") +
    `<form class="kwadd" id="kwF"><input id="kwIn" placeholder="Aggiungi parola chiave" aria-label="Aggiungi parola chiave"><button class="btn sm pri" type="submit">Aggiungi</button></form>`;
  $("onlyKw").checked = !!st.onlyKw;
}

function stats() {
  const { doc, st } = cur, p = allItems(doc, st);
  const vids = st.src.video ? (doc?.videos || []).length + (st.vids || []).length : 0;
  document.querySelector('.views [data-v="video"]').hidden = !st.src.video;
  $("stats").innerHTML = [[live(doc, st).filter((i) => !S.read.includes(i.id)).length, "notizie da leggere", "unread"], [vids, "video e podcast", "video"],
    [new Set(p.flatMap((i) => i.countries?.length ? i.countries : [i.country]).filter(Boolean)).size, "paesi", "country"], [p.filter((i) => S.arch.includes(i.id)).length, "in archivio", "arch"]]
    .filter(([, , g]) => g !== "video" || st.src.video)
    .map(([n, l, g]) => `<button type="button" data-st="${g}"><strong>${n}</strong><span>${l} ›</span></button>`).join("");
}

function ctx() {
  const st = cur.st, c = st.ctx;
  if (!c || !st.qv) { $("ctxOut").innerHTML = `<h2>Cosa ha capito l'app</h2><p class="note">Scrivi il contesto e premi "Salva e capisci il contesto": l'app confronta il significato delle tue frasi con quello di ogni notizia, le ordina e le collega.</p>`; return; }
  $("ctxOut").innerHTML = `<h2>Cosa ha capito l'app</h2>
<p>Ho letto ${st.sents.length === 1 ? "la tua descrizione" : `${st.sents.length} frasi`} e le ho confrontate con ${c.total} notizie.</p>
${st.interp?.it.length ? `<strong>Cosa ho capito che cerchi</strong><div class="pills">${st.interp.it.map((x) => `<span>${esc(x)}</span>`).join("")}</div>` : ""}
${st.interp?.en.length ? `<strong>Parole che userò per cercare nel mondo</strong> <span class="note">con "Cerca novità adesso"</span><div class="pills">${st.interp.en.map((x) => `<span>${esc(x)}</span>`).join("")}</div>` : st.interp?.it.length && !Lx.hasDict("it-en") ? `<p class="note">Per cercare questi concetti anche nelle fonti in inglese scarica il dizionario Italiano → Inglese in Impostazioni (dalla pagina iniziale), poi premi di nuovo "Salva e capisci il contesto".</p>` : ""}
<strong>Le tue richieste e quante notizie ci corrispondono</strong>
<ul>${c.per.map((p) => `<li>«${esc(p.s)}»: <strong>${p.n}</strong> ${p.n === 1 ? "notizia molto vicina" : "notizie molto vicine"}</li>`).join("")}</ul>
${c.cats.length ? `<strong>I temi più vicini a te</strong><div class="pills">${c.cats.map(([k, n]) => `<span>${esc(CAT[k] || k)} (${n})</span>`).join("")}</div>` : ""}
${c.tags.length ? `<strong>Parole che ricorrono nelle notizie più vicine</strong> <span class="note">tocca per aggiungerle alle tue parole chiave</span><div class="pills">${c.tags.map((x) => `<button type="button" data-add="${esc(x)}">+ ${esc(x)}</button>`).join("")}</div>` : ""}
${c.weak ? `<strong>Meno vicino a te</strong><div class="pills"><span class="no">${esc(c.weak)}</span></div>` : ""}`;
}

function card(i, hl) {
  const st = cur.st, open = S.open.includes(i.id), deep = S.deep.includes(i.id), arch = S.arch.includes(i.id), rd = S.read.includes(i.id), r = st.rel?.[i.id];
  const P = allItems(cur.doc, st);
  const relW = r?.punteggio != null ? (r.punteggio >= 70 ? "Molto pertinente" : r.punteggio >= 40 ? "Pertinente" : "Poco pertinente") : "";
  const linked = (i.rel || []).map((id) => P.find((x) => x.id === id)).filter((x) => x && !S.del.includes(x.id));
  const ev = EV[i.ev] || EV.n;
  return `<article class="card${hl ? " top1" : ""}${rd ? " isread" : ""}" id="n-${esc(i.id)}" data-id="${esc(i.id)}">
<h3 style="margin:0"><button type="button" class="head" data-a="open" aria-expanded="${open}"><span style="flex:1;display:block"><span class="meta">${rd ? "" : '<span class="unread-dot" aria-hidden="true"></span><strong style="color:var(--acc)">Da leggere</strong>'}${hl ? '<span class="pin">Novità principale</span>' : ""}${i.found ? '<span class="found">Trovata ora</span>' : ""}<span class="tag ${ev[0]}">${ev[1]}</span><span>${esc(i.kind === "trial" ? "Trial" : CAT[i.cat] || "Altro")}</span>${i.country ? `<span>${esc(i.country)}</span>` : ""}<span>${fmt(i.date)}</span></span><span class="ttl"><span>${esc(shown(i).title)}</span>${r?.punteggio != null ? `<span class="pct ${r.punteggio >= 70 ? "hi" : r.punteggio >= 40 ? "mid" : "lo"}" title="${relW}">${r.punteggio}%</span>` : ""}</span></span><span class="chev" aria-hidden="true">⌄</span></button></h3>
${open ? `<div class="body">${i.title_orig && i.title_orig !== i.title && !S.orig[i.id] ? `<p class="orig">Titolo originale: ${esc(i.title_orig)}</p>` : ""}${shown(i).sum ? `<p class="sumtxt">${esc(shown(i).sum)}</p>` : ""}${okUrl(i.url) && i.kind !== "trial" ? `<p><button class="btn pri" data-a="reader">Leggi tutta la notizia</button></p>` : ""}
${i.status ? `<p><strong>${esc(i.status)}</strong>${i.phase ? " · " + esc(i.phase) : ""}${i.countries?.length ? " · Paesi: " + esc(i.countries.slice(0, 8).join(", ")) : ""}</p>` : ""}
${r?.frase || r?.hits?.length ? `<div class="why"><strong>Perché ti riguarda</strong>${r.frase ? `È vicina a quello che hai scritto: «${esc(r.frase)}».` : ""}${r.hits?.length ? ` Contiene le tue parole chiave: ${esc(r.hits.join(", "))}.` : ""}</div>` : ""}
${linked.length ? `<p class="links">Collegata a: ${linked.map((x) => `<a href="#${esc(cur.meta.id)}" data-go="${esc(x.id)}">${esc(x.title)}</a>`).join(" · ")}</p>` : ""}
<div class="you"><strong>Cosa significa per te</strong>${esc(i.you)}</div><p class="note">${i.orig ? "Pubblicato da " + esc(i.orig) + " · " : ""}Fonte: ${esc(i.site)}</p>
<div class="acts">
<button class="btn sm" data-a="deep" aria-expanded="${deep}">${deep ? "Chiudi approfondimento" : "Approfondisci"}</button>
${foreign(i) ? (isTrView(i) ? `<button class="btn sm" data-a="orig">Lingua originale</button>` : `<button class="btn sm" data-a="tr">Traduci questa notizia</button>`) : ""}

${okUrl(i.url) ? `<a class="btn sm" href="${esc(i.url)}" target="_blank" rel="noopener">Vai al sito ↗</a><button class="btn sm" data-a="share" aria-expanded="${shareOpen === i.id}">Condividi</button>` : ""}
${shareOpen === i.id && okUrl(i.url) ? (() => { const t = shown(i).title + "\n" + i.url; return `<div class="sharebox" role="group" aria-label="Condividi la notizia"><a class="btn sm" href="mailto:?subject=${encodeURIComponent(shown(i).title)}&body=${encodeURIComponent(t)}">✉ Email</a><a class="btn sm" href="whatsapp://send?text=${encodeURIComponent(t)}">WhatsApp</a><button class="btn sm" data-a="copy">Copia indirizzo</button></div>`; })() : ""}
<button class="btn sm" data-a="read">${rd ? "Segna come non letta" : "Segna come letta"}</button>
<button class="btn sm" data-a="arch">${arch ? "Togli dall'archivio" : "Archivia"}</button>
<button class="btn sm" data-a="del">Elimina</button>
</div>
${deep ? `<div class="deep">
<div><h4>Persone e istituzioni</h4>${(i.people || []).length ? `<ul>${i.people.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : '<p class="note">Non indicate dalla fonte.</p>'}${(i.centres || []).length ? `<h4 style="margin-top:10px">Centri</h4><ul>${i.centres.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}</div>
<div><h4>Riferimenti</h4><ul>${okUrl(i.url) ? `<li><a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.site || "Fonte")} (fonte principale)</a></li>` : ""}${(i.refs || []).filter((x) => okUrl(x[1])).map(([l, u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(l)}</a></li>`).join("")}</ul>${(i.tags || []).length ? `<h4 style="margin-top:10px">Parole chiave della fonte</h4><p class="note">${esc(i.tags.join(", "))}</p>` : ""}</div>
<div><h4>Contatti</h4>${(i.contacts || []).length ? `<ul>${i.contacts.map(([l, v]) => `<li>${esc(l)}<br>${okUrl(v) ? `<a href="${esc(v)}" target="_blank" rel="noopener">${esc(v)}</a>` : /^[^\s@<>"]+@[^\s@<>"]+$/.test(v || "") ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : esc(v)}</li>`).join("")}</ul>` : '<p class="note">La fonte non pubblica contatti diretti. Apri il sito per trovare l\'ufficio stampa o i contatti.</p>'}</div>
</div>` : ""}
</div>` : ""}
</article>`;
}

function list() {
  $("vSet").hidden = view !== "set"; $("vList").hidden = view === "set";
  $("filters").hidden = view === "video" || view === "set";
  if (view === "set") { kw(); ctx(); $("field").innerHTML = FIELD_KEYS.map((k) => `<option value="${k}" ${k === cur.st.field ? "selected" : ""}>${esc(FIELDS[k].label)}</option>`).join("") + `<option value="" ${!FIELDS[cur.st.field] ? "selected" : ""}>Altro / generale</option>`; $("minPct").value = cur.st.minPct || 0; $("minPctV").textContent = (cur.st.minPct || 0) + "%"; $("desc").value = cur.st.desc || ""; document.querySelectorAll("[data-src]").forEach((c) => { c.checked = cur.st.src[c.dataset.src] !== false; }); return; }
  const { doc, st } = cur;
  if (view === "video") {
    const vids = (st.src.video ? (doc?.videos || []).concat((st.vids || []).filter((v) => !(doc?.videos || []).some((x) => x.id === v.id))) : []).slice().sort((a, b) => String(b.date).localeCompare(a.date));
    $("list").innerHTML = vids.length ? `<div class="vids">${vids.map((v) => `<a class="vid" href="${esc(v.url)}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit">
<div class="thumb">${okUrl(v.thumb) ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ""}<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="27" fill="#ff5a36"/><path d="M23 18v20l16-10z" fill="#fff"/></svg><span>${esc(v.kind || "Video")}</span></div>
<div class="b"><div class="meta">${esc(v.by)} · ${esc(v.when) || fmt(v.date)}</div><h3>${esc(v.title || v.title_orig)}</h3>${v.about ? `<p class="note" style="margin:0">${esc(v.about)}</p>` : ""}</div></a>`).join("")}</div><p class="note">I video si aprono sul sito che li pubblica.</p>`
      : '<div class="empty">Ancora nessun video per questo argomento.</div>';
    return;
  }
  const q = $("q").value.trim().toLowerCase();
  let lowN = 0;
  const sc = (i) => st.rel?.[i.id]?.punteggio ?? (st.rel?.[i.id]?.hits?.length ? 50 + st.rel[i.id].hits.length : -1);
  const rows = allItems(doc, st).filter((i) => !S.del.includes(i.id) && (view === "arch") === S.arch.includes(i.id) &&
    (cat === "all" || (cat === "trial" ? i.kind === "trial" : i.cat === cat && i.kind !== "trial")) &&
    (country === "all" || i.country === country || (i.countries || []).includes(country)) &&
    (!st.onlyKw || kwHits(i, st.kw).length) &&
    (view !== "news" || !st.minPct || (st.rel?.[i.id]?.punteggio ?? 100) >= st.minPct || (lowN++, false)) &&
    (!q || [i.title, i.title_orig, i.sum, (i.people || []).join(" "), (i.tags || []).join(" ")].join(" ").toLowerCase().includes(q)))
    .sort((a, b) => { const d = String(b.date).localeCompare(a.date), ra = S.read.includes(a.id), rb = S.read.includes(b.id);
      return sort === "rel" ? sc(b) - sc(a) || d : sort === "unread" ? (ra - rb) || d : sort === "read" ? (rb - ra) || d : d; });
  const plain = view === "news" && cat === "all" && country === "all" && !q;
  const vis = rows.slice(0, 150);
  // gruppi per data della notizia
  const age = (i) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(i.date || ""); return m ? (Date.now() - new Date(+m[1], m[2] - 1, +m[3])) / 864e5 : null; };
  const G = [["Recenti · ultimi 2 mesi", (d) => d != null && d <= 61], ["Da 2 a 6 mesi fa", (d) => d != null && d > 61 && d <= 183], ["Più di 6 mesi fa", (d) => d != null && d > 183], ["Senza data", (d) => d == null]];
  let n = 0;
  const html = G.map(([label, f]) => {
    const g = vis.filter((i) => f(age(i)));
    if (!g.length) return "";
    return `<h2 class="grp">${label} <span>${g.length}</span></h2>` + g.map((i) => card(i, plain && n++ === 0)).join("");
  }).join("");
  const lowNote = lowN ? `<p class="note">${lowN === 1 ? "1 notizia è nascosta perché" : lowN + " notizie sono nascoste perché"} sotto il ${st.minPct}% di pertinenza. Puoi cambiare la soglia in Impostazioni argomento.</p>` : "";
  $("list").innerHTML = vis.length ? html + (rows.length > vis.length ? `<p class="note">Mostrate le prime 150 di ${rows.length}. Usa i filtri o la ricerca per vedere le altre.</p>` : "") + lowNote
    : `<div class="empty">${view === "arch" ? "L'archivio è vuoto. Usa Archivia su una notizia per conservarla qui." : allItems(doc, st).length ? "Nessuna notizia con questi filtri." : "Ancora nessuna notizia. Premi Cerca novità adesso."}</div>` + lowNote;
}

function filters() {
  const P = allItems(cur.doc, cur.st);
  $("tabs").innerHTML = CATS.filter(([k]) => k === "all" || P.some((i) => (k === "trial" ? i.kind === "trial" : i.cat === k && i.kind !== "trial"))).map(([k, l]) => `<button type="button" data-c="${k}" aria-pressed="${k === cat}">${l}</button>`).join("");
  $("country").innerHTML = `<option value="all">Tutto il mondo</option>` + [...new Set(P.flatMap((i) => i.countries?.length ? i.countries : [i.country]).filter(Boolean))].sort().map((c) => `<option ${c === country ? "selected" : ""}>${esc(c)}</option>`).join("");
  $("sort").value = sort;
}

function render() {
  if (!cur) return; stats(); filters(); list();
  const f = live(cur.doc, cur.st).filter(foreign);
  $("trBar").hidden = !f.length;
  $("trAll").disabled = trRun;
}

async function route() {
  const id = decodeURIComponent(location.hash.slice(1));
  // i capitoli del manuale (#m-...) restano sulla pagina del manuale
  if (id.startsWith("m-") && document.getElementById(id)) { if (!$("vMan").hidden) { $(id).scrollIntoView({ block: "start" }); return; } }
  const gen = id === "impostazioni", man = id === "manuale";
  const meta = id && id !== "home" && !gen && !man ? metaOf(id) : null;
  $("hHome").hidden = $("vHome").hidden = !!meta || gen || man; $("hTopic").hidden = $("vTopic").hidden = !meta;
  $("hGen").hidden = $("vGen").hidden = !gen;
  $("hMan").hidden = $("vMan").hidden = !man;
  if (man) { cur = null; scrollTo(0, 0); return; }
  if (gen) { cur = null; dicts(); showVer(); hiddenList(); return; }
  if (!meta) { cur = null; home(); return; }
  const st = tState(meta.id, meta);
  let doc = null;
  if (INDEX.some((t) => t.id === meta.id)) { try { doc = await loadDoc(meta.id); } catch { $("aiState").textContent = "Non riesco a caricare le notizie. Controlla la connessione."; } }
  cur = { meta: { ...meta, ...(doc?.topic || {}) }, doc, st };
  $("tTitle").textContent = meta.name;
  $("asideMed").hidden = st.field !== "medicina";
  cat = "all"; country = "all"; view = "news";
  document.querySelectorAll(".views button").forEach((x) => x.setAttribute("aria-pressed", x.dataset.v === "news"));
  rank(doc, st);
  render();
}

// ---------------------------------------------------------------- busy / toast
let bt;
const STEPS = { se: ["Avvio la ricerca"], an: ["Leggo la descrizione", "Collego le notizie al tuo contesto"] };
const labels = {};
function setBusy(b, msg, kind) {
  busy = b; clearInterval(bt);
  ["bAn", "bSe2"].forEach((id) => { const el = $(id); el.disabled = b; labels[id] ??= el.textContent;
    if (b && ((kind === "se") === (id === "bSe2"))) el.innerHTML = '<span class="spin" aria-hidden="true"></span>' + (kind === "se" ? "Sto cercando…" : "Sto analizzando…");
    else if (!b) el.textContent = labels[id]; });
  $("busy").hidden = !b; $("aiState").textContent = b ? "" : msg || "";
  if (b) { const t0 = Date.now(); $("bMsg").textContent = msg; $("bStep").textContent = (STEPS[kind] || STEPS.se)[0] + "…"; const tick = () => { $("bSecs").textContent = Math.floor((Date.now() - t0) / 1000) + " s"; }; tick(); bt = setInterval(tick, 1000); }
}
let tt;
function toast(msg, undo) { lastUndo = undo; $("tMsg").textContent = msg; $("undo").hidden = !undo; $("toast").hidden = false; clearTimeout(tt); tt = setTimeout(() => ($("toast").hidden = true), 6000); }

// ---------------------------------------------------------------- events
function setView(v) { view = v; document.querySelectorAll(".views button").forEach((x) => x.setAttribute("aria-pressed", x.dataset.v === v)); list(); }
$("undo").addEventListener("click", () => { if (lastUndo) { lastUndo(); save(); render(); } $("toast").hidden = true; });
document.querySelector(".views").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setView(b.dataset.v); });
$("bSet").addEventListener("click", () => { setView("set"); $("vTopic").scrollIntoView({ block: "start" }); });
$("bSe2").addEventListener("click", () => { if (view === "set" || view === "video") setView("news"); searchNow(); });
$("bAn").addEventListener("click", understand);

// ---------------------------------------------------------------- eliminare un argomento (solo su questo telefono)
let delArm = 0;
$("bDelT").addEventListener("click", (e) => {
  const b = e.currentTarget;
  if (!cur) return;
  if (Date.now() - delArm > 4000) { delArm = Date.now(); b.textContent = "Tocca di nuovo per eliminare"; setTimeout(() => { if (Date.now() - delArm >= 4000) b.textContent = "Elimina questo argomento"; }, 4100); return; }
  delArm = 0; b.textContent = "Elimina questo argomento";
  const id = cur.meta.id, name = cur.meta.name, st = S.topics[id];
  const li = S.local.findIndex((t) => t.id === id), loc = li >= 0 ? S.local[li] : null;
  if (loc) { S.local.splice(li, 1); delete S.topics[id]; } else S.hidden.push(id); // gli argomenti automatici tengono contesto e parole chiave per il ripristino
  save();
  location.hash = "home";
  setTimeout(() => toast(`Argomento "${name}" eliminato`, () => {
    if (loc) S.local.splice(li, 0, loc); else S.hidden = S.hidden.filter((x) => x !== id);
    if (st) S.topics[id] = st;
    save(); route();
  }), 50);
});
function hiddenList() {
  const h = INDEX.filter((t) => S.hidden.includes(t.id));
  $("hidBox").hidden = !h.length;
  $("hidList").innerHTML = h.map((t) => `<div class="dict"><strong>${esc(t.name)}</strong><button type="button" class="btn sm" data-unhide="${esc(t.id)}">Ripristina</button></div>`).join("");
}
$("hidList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-unhide]"); if (!b) return;
  S.hidden = S.hidden.filter((x) => x !== b.dataset.unhide); save(); hiddenList(); toast("Argomento ripristinato", null);
});
$("stats").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-st]"); if (!b) return; const g = b.dataset.st;
  if (g === "unread") { sort = "unread"; $("sort").value = sort; setView("news"); }
  else if (g === "country") { setView("news"); $("country").focus(); try { $("country").showPicker(); } catch { /* non supportato */ } }
  else setView(g);
  $("vTopic").scrollIntoView({ block: "start" });
});
$("tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; cat = b.dataset.c; filters(); list(); });
$("country").addEventListener("change", (e) => { country = e.target.value; list(); });
$("sort").addEventListener("change", (e) => { sort = e.target.value; list(); });
$("q").addEventListener("input", list);
document.querySelectorAll("[data-src]").forEach((c) => c.addEventListener("change", () => {
  cur.st.src[c.dataset.src] = c.checked; rank(cur.doc, cur.st); save(); stats(); filters();
  $("asideMed").hidden = cur.st.field !== "medicina";
}));
$("onlyKw").addEventListener("change", (e) => { cur.st.onlyKw = e.target.checked; save(); });
$("desc").addEventListener("change", (e) => { cur.st.desc = e.target.value.trim(); save(); });
$("kw").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-k]"); if (!b) return; const st = cur.st, k = +b.dataset.k, w = st.kw[k];
  st.kw.splice(k, 1); rank(cur.doc, st); save(); kw(); toast(`Tolta "${w}"`, () => { st.kw.splice(k, 0, w); rank(cur.doc, st); });
});
$("ctxOut").addEventListener("click", (e) => { const b = e.target.closest("button[data-add]"); if (!b) return; if (!cur.st.kw.includes(b.dataset.add)) cur.st.kw.push(b.dataset.add); rank(cur.doc, cur.st); save(); kw(); ctx(); });
document.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "newT") {
    const name = $("ntName").value.trim(); if (!name) return;
    let id = slug(name); while (metaOf(id)) id += "-2";
    const fk = $("ntType").value, F2 = FIELDS[fk], med = fk === "medicina";
    S.local.push({ id, name, field: F2 ? fk : "", medical: med, sources: { notizie: true, video: true, studi: !!F2?.studi, trial: !!F2?.trial }, keywords: $("ntKw").value.split(",").map((s) => s.trim()).filter(Boolean) });
    const st = tState(id, S.local.at(-1)); st.desc = $("ntDesc").value.trim(); save(); e.target.reset(); location.hash = id;
  }
  if (e.target.id === "kwF") { const v = $("kwIn").value.trim(); if (v && !cur.st.kw.includes(v)) { cur.st.kw.push(v); rank(cur.doc, cur.st); save(); kw(); $("kwIn").focus(); } }
});
$("list").addEventListener("click", async (e) => {
  const g = e.target.closest("a[data-go]");
  if (g) { e.preventDefault(); const tg = g.dataset.go; if (!S.open.includes(tg)) { S.open.push(tg); if (!S.read.includes(tg)) S.read.push(tg); save(); list(); } const el = $("n-" + tg); if (el) { el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); el.querySelector(".head")?.focus({ preventScroll: true }); } return; }
  const b = e.target.closest("button[data-a]"); if (!b) return;
  const id = b.closest(".card").dataset.id, a = b.dataset.a, it = allItems(cur.doc, cur.st).find((i) => i.id === id);
  if (a === "open") {
    toggle(S.open, id); if (S.open.includes(id) && !S.read.includes(id)) S.read.push(id);
  }
  if (a === "tr") {
    delete S.orig[id];
    if (needsTr(it)) { b.disabled = true; b.innerHTML = '<span class="spin" aria-hidden="true"></span>Traduco…'; try { await translateItem(it); } catch (x) { console.warn(x); toast("Traduzione non riuscita", null); } }
  }
  if (a === "orig") S.orig[id] = true;
  if (a === "reader") { openReader(it); return; }
  if (a === "deep") toggle(S.deep, id);
  if (a === "read") toggle(S.read, id);
  if (a === "arch") { const was = S.arch.includes(id); toggle(S.arch, id); toast(was ? "Riportata tra le notizie" : "Notizia archiviata", () => toggle(S.arch, id)); }
  if (a === "del") { S.del.push(id); toast("Notizia eliminata", () => S.del.splice(S.del.indexOf(id), 1)); }
  if (a === "share") shareOpen = shareOpen === id ? null : id;
  if (a === "copy") {
    try { await navigator.clipboard.writeText(it.url); }
    catch { const ta = document.createElement("textarea"); ta.value = it.url; document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove(); }
    shareOpen = null; toast("Indirizzo copiato: incollalo dove vuoi", null);
  }
  save(); render();
});
addEventListener("hashchange", route);
// nell'app Android i link esterni si aprono nel browser del telefono
if (NATIVE) document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href]"); if (!a) return;
  const u = a.getAttribute("href");
  if (/^https?:\/\//.test(u)) { e.preventDefault(); window.Capacitor.Plugins.Browser?.open({ url: u }).catch(() => { location.href = u; }); }
}, true);

// avviso di nuova versione (solo nell'app Android): confronta il numero di build con l'ultima pubblicata
let MYBUILD = null, MYNATIVE = "", LATEST = null;
const verName = (b) => (b ? "1.0." + b : "di prova");
async function myBuild() {
  if (MYBUILD == null) { try { const v = await (await fetch("version.json")).json(); MYBUILD = +v.build || 0; MYNATIVE = v.native || ""; } catch { MYBUILD = 0; } }
  return MYBUILD;
}
// aggiornamento dall'interno dell'app: se cambia solo la parte "pagine" (quasi sempre) l'app scarica il pacchetto
// e lo installa da sola, senza passare dal file APK. Il pacchetto è accettato solo se firmato con la stessa chiave
// che firma l'app (verifica qui sotto) e se il suo contenuto corrisponde all'impronta firmata (verifica del plugin).
const UPD = () => (NATIVE ? window.Capacitor?.Plugins?.CapacitorUpdater : null);
if (UPD()) UPD().notifyAppReady().catch(() => {});
const UPD_PUB = "MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAxsRvHNJakAzod0QNqFSQGO8splIRxyND7aNHT2CI339i6pYt3T+HGFd+zO/P2ZdxNNuU2oDTsjJ0ILiubdn1ZlTOv0eyER7adx7CakgE2uopCDGj3mJSGm/uxEdszCo9MobaDzfeULfSxkL9wqTRdXUTxDF7hIUT+RgZH5N7WkVnt5nwAEW2fQnviVg7q2TMm/uOgFrkGMfCOsv6+0vgVmv09tpi+BrureJmeC8Pebu7FEky/KeuAFR9Ywx4X3KZc7UybceGdarQUnaQ1IUZsyq5nk6JwhM/GekT2NlgpTzH9cxvKZvWCwfj3gFiO8EQyLJMzvwmn5ZKdLCqjLBzoD5X8CtLwu0IrHB/HtJRDmuDRhI6alsVMGW/kWgOK4LnE9iXISuJ7CT6C/kjtn7pJOCzw/ertQzFmLK8WVmBa8lvDBFTHPL/Do7PiJthcOItWKE4vZ6iO86Rco/7+alhHevK00DC+oYuA0qHjCwEdpMNbMJx08B6xcm/hPQZBomza0XDrXyiHBoalAEhwSTsHSCYabf9sxQAW6AZY13kiRIkST+XTEo/mHiDwbV5DPzfHn0u13UxTimQZiPEN1r1Ao8JBT1vpn7bfPxEIFQ72f8kn7+D8l4lGonZTtze7gRS1cGpVPgldmHbzZav1dHqhd9VNXLxhf4VFhnqpSgJrfECAwEAAQ==";
let LIVE = null; // { id, build } quando un aggiornamento è scaricato e pronto
async function liveUpdate(rel, latest) {
  const U = UPD(); if (!U || !MYNATIVE) return false;
  const a = Object.fromEntries((rel.assets || []).map((x) => [x.name, x.browser_download_url]));
  if (!a["update.json"] || !a["update.sig"] || !a["bundle.zip"]) return false;
  const txt = await (await fetch(a["update.json"])).text();
  const sig = Uint8Array.from(atob((await (await fetch(a["update.sig"])).text()).trim()), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("spki", Uint8Array.from(atob(UPD_PUB), (c) => c.charCodeAt(0)), { name: "RSA-PSS", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "RSA-PSS", saltLength: 32 }, key, sig, new TextEncoder().encode(txt)))) throw new Error("firma non valida");
  const info = JSON.parse(txt);
  if (+info.build !== latest || info.native !== MYNATIVE) return false; // cambia anche la parte Android: serve l'APK
  const ver = "1.0." + info.build;
  let b = ((await U.list()).bundles || []).find((x) => x.version === ver && x.status !== "error");
  if (!b) b = await U.download({ url: a["bundle.zip"], version: ver, checksum: info.sha256 });
  await U.next({ id: b.id }); // se non tocchi "Aggiorna ora", si applica alla prossima riapertura
  LIVE = { id: b.id, build: info.build };
  return true;
}
function upBar(latest) {
  const live = LIVE && LIVE.build === latest;
  $("upTxt").textContent = live ? `La versione 1.0.${latest} è pronta.` : "È disponibile una nuova versione dell'app.";
  $("upNow").hidden = !live; $("upLink").hidden = live;
}
async function showVer() {
  const b = await myBuild();
  $("verTop").textContent = b ? "Versione 1.0." + b : "Versione di prova"; $("verNow").textContent = verName(b);
  $("verDl").hidden = !(LATEST && LATEST > b);
  $("verDl").textContent = LIVE && LIVE.build === LATEST ? "Aggiorna ora" : "Scarica la nuova versione";
  $("verState").textContent = LATEST == null ? "" : LATEST > b ? `È disponibile la versione 1.0.${LATEST}.` : "È la versione più recente.";
}
async function checkUpdate(force) {
  await showVer();
  if (!NATIVE && !force) return;
  try {
    const last = +(localStorage.getItem("nf-upcheck") || 0);
    if (!force && Date.now() - last < 2 * 6e4 && !localStorage.getItem("nf-upnew")) return;
    const mine = await myBuild();
    const rel = await (await fetch("https://api.github.com/repos/G1thub123-pippo/News-finder/releases/latest")).json();
    const latest = +String(rel.tag_name || "").split(".").pop();
    if (!latest) throw new Error("risposta senza versione");
    LATEST = latest;
    localStorage.setItem("nf-upcheck", String(Date.now()));
    const [dv, dt] = (localStorage.getItem("nf-updismiss") || "0,0").split(",").map(Number);
    if (latest > mine) {
      localStorage.setItem("nf-upnew", "1");
      if (!LIVE || LIVE.build !== latest) await liveUpdate(rel, latest).catch(() => false);
      upBar(latest); $("upbar").hidden = dv === latest && Date.now() - dt < 864e5;
    } else localStorage.removeItem("nf-upnew");
    showVer();
  } catch { if (force) $("verState").textContent = "Non riesco a controllare adesso: verifica la connessione e riprova."; }
}
// l'app Android resta aperta in sottofondo: ricontrolla ogni volta che torna in primo piano
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { checkUpdate(); setTimeout(autoRefresh, 1500); } });
$("bVer").addEventListener("click", async (e) => {
  const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spin" aria-hidden="true"></span>Controllo…';
  await checkUpdate(true); b.disabled = false; b.textContent = "Controlla aggiornamenti";
});
// "Più tardi": l'avviso per questa versione torna il giorno dopo (resta comunque in Impostazioni)
$("verDl").addEventListener("click", (e) => { if (LIVE && LIVE.build === LATEST) { e.preventDefault(); e.stopPropagation(); $("upNow").click(); } }, true);
$("upNow").addEventListener("click", (e) => {
  if (!LIVE) return; e.currentTarget.disabled = true; e.currentTarget.innerHTML = '<span class="spin" aria-hidden="true"></span>Aggiorno…';
  UPD().set({ id: LIVE.id }).catch(() => { e.currentTarget.disabled = false; e.currentTarget.textContent = "Aggiorna ora"; toast("Aggiornamento non riuscito: riprova più tardi", null); });
});
$("upClose").addEventListener("click", () => { $("upbar").hidden = true; localStorage.setItem("nf-updismiss", `${LATEST || 0},${Date.now()}`); });


// ---------------------------------------------------------------- lingua, dizionari, lettore
const langOf = (i) => (i.untranslated || i.found) ? (i.lang || "en") : "it";
function shown(i) {
  if (S.orig[i.id]) return { title: i.title_orig || i.title, sum: i.sum_orig || i.sum };
  const t = S.tr[i.id]; return t && t.lang === S.lang ? t : { title: i.title, sum: i.sum };
}
// la notizia esiste in un'altra lingua (originale straniero, oppure tradotta dalla ricerca del mattino)
const foreign = (i) => langOf(i) !== S.lang || !!(i.title_orig && i.title_orig !== i.title);
const isTrView = (i) => foreign(i) && !S.orig[i.id] && !needsTr(i);
function needsTr(i) { return langOf(i) !== S.lang && S.tr[i.id]?.lang !== S.lang; }

function dicts() {
  $("lang").innerHTML = Object.entries(Lx.LANGS).map(([k, v]) => `<option value="${k}" ${k === S.lang ? "selected" : ""}>${v}</option>`).join("");
  const pairs = [...new Set([...Lx.neededFor(S.lang), "it-en"])];
  $("dicts").innerHTML = pairs.map((p) => `<div class="dict"><span><strong>${esc(Lx.pairName(p))}</strong><br><span class="note">${p === "it-en" && !Lx.neededFor(S.lang).includes(p) ? "Serve alla ricerca per capire meglio quello che scrivi" : "Per leggere le notizie in " + esc(Lx.LANGS[S.lang])}</span></span>
${Lx.hasDict(p) ? `<span><span class="ok">Scaricato</span> <button type="button" class="btn sm" data-rm="${p}">Elimina</button></span>` : `<button type="button" class="btn sm pri" data-dl="${p}">Scarica (~130 MB)</button>`}</div>`).join("");
}
$("lang").addEventListener("change", (e) => { S.lang = e.target.value; save(); dicts(); if (cur) render(); });
$("dicts").addEventListener("click", async (e) => {
  const d = e.target.closest("[data-dl]"), r = e.target.closest("[data-rm]");
  if (r) { await Lx.removeDict(r.dataset.rm); dicts(); toast("Dizionario eliminato", null); return; }
  if (!d || busy) return;
  const p = d.dataset.dl;
  d.disabled = true; d.innerHTML = '<span class="spin" aria-hidden="true"></span>Scarico…';
  try {
    await Lx.loadDict(p, (l, t) => { d.innerHTML = `<span class="spin" aria-hidden="true"></span>${Math.round(l / 1048576)} di ${Math.round(t / 1048576)} MB`; });
    toast("Dizionario pronto: " + Lx.pairName(p), null);
  } catch (x) { console.error(x); toast("Download non riuscito: controlla la connessione e riprova", null); }
  dicts();
});

// "Traduci tutto": traduce tutte le notizie dell'argomento che sono in un'altra lingua
let trRun = false;
async function translateAll() {
  if (trRun || !cur || busy) return;
  const my = cur, L = Lx.LANGS[S.lang] || S.lang;
  live(cur.doc, cur.st).forEach((i) => delete S.orig[i.id]);
  save(); render();
  const need = live(cur.doc, cur.st).filter(needsTr);
  if (!need.length) { $("aiState").textContent = `Tutte le notizie sono in ${L}.`; return; }
  const todo = need.filter((i) => Lx.canTranslate(langOf(i), S.lang));
  const miss = [...new Set(need.filter((i) => !Lx.canTranslate(langOf(i), S.lang)).flatMap((i) => (Lx.pathFor(langOf(i), S.lang) || []).filter((p) => !Lx.hasDict(p))))];
  if (!todo.length) {
    if (miss.length) $("aiState").innerHTML = `${need.length === 1 ? "Una notizia è" : need.length + " notizie sono"} in un'altra lingua. Per tradurle scarica il dizionario <strong>${esc(miss.map(Lx.pairName).join(", "))}</strong> in <a href="#impostazioni">Home → Impostazioni</a>.`;
    return;
  }
  trRun = true;
  let ok = 0;
  for (let k = 0; k < todo.length; k++) {
    if (cur !== my || busy) break;
    $("aiState").innerHTML = SPIN + `Traduco le notizie in ${esc(L)}: ${k + 1} di ${todo.length}`;
    try { if (await translateItem(todo[k])) ok++; } catch (x) { console.warn(x); $("aiState").textContent = "La traduzione non è riuscita: prova a chiudere e riaprire l'app."; trRun = false; render(); return; }
    if (k % 3 === 2) render();
  }
  trRun = false;
  if (cur === my) { render(); if (!busy) $("aiState").textContent = ok ? `Tradotte ${ok} notizie in ${L}.` : ""; }
}

async function translateItem(i) {
  const src = langOf(i);
  if (!Lx.canTranslate(src, S.lang)) { toast("Per tradurre scarica il dizionario in Impostazioni → Lingua e traduttore", null); return false; }
  const [t, s] = await Lx.translate([i.title_orig || i.title, i.sum_orig && src !== "it" ? i.sum_orig : i.sum], src, S.lang);
  S.tr[i.id] = { lang: S.lang, title: t, sum: s };
  save();
  return true;
}

const SPIN = '<span class="spin" aria-hidden="true" style="display:inline-block;vertical-align:middle;border-color:rgba(127,127,127,.35);border-top-color:var(--acc)"></span> ';
let rdAbort = 0;
async function openReader(i) {
  const my = ++rdAbort;
  $("reader").hidden = false; document.body.style.overflow = "hidden";
  $("rdTitle").textContent = shown(i).title; $("rdText").innerHTML = ""; $("rdOrig").href = i.url;
  $("rdState").innerHTML = SPIN + "Apro la pagina…";
  let art;
  try {
    const r = await fetch(i.url, { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36", Accept: "text/html,application/xhtml+xml", "Accept-Language": "it,en;q=0.8" } });
    art = r.ok ? Lx.extractArticle(await r.text()) : null;
  } catch { art = null; }
  if (my !== rdAbort) return;
  if (!art || !art.paras.length || art.paras.join(" ").length < 400) {
    // il sito non si lascia leggere (abbonamento, blocco dei programmi automatici): lo apro nel browser dentro l'app
    if (NATIVE && window.Capacitor?.Plugins?.Browser) { closeReader(); toast("Questo sito non si lascia leggere qui: lo apro nel browser", null); window.Capacitor.Plugins.Browser.open({ url: i.url }).catch(() => {}); return; }
    $("rdState").textContent = "Il lettore funziona nell'app Android. Qui apri la pagina originale.";
    return;
  }
  const src = Lx.detectLang(art.paras.join(" "));
  $("rdText").innerHTML = art.paras.map((p) => `<p class="${src !== S.lang ? "pend" : ""}">${esc(p)}</p>`).join("");
  if (src === S.lang) { $("rdState").textContent = ""; return; }
  if (!Lx.canTranslate(src, S.lang)) {
    const path = Lx.pathFor(src, S.lang);
    $("rdState").textContent = path ? `Testo in lingua originale. Per tradurlo scarica in Impostazioni: ${path.filter((p) => !Lx.hasDict(p)).map(Lx.pairName).join(", ")}.` : "Testo in lingua originale: per questa lingua non c'è un dizionario.";
    $("rdText").querySelectorAll("p").forEach((p) => p.classList.remove("pend"));
    return;
  }
  const ps = [...$("rdText").querySelectorAll("p")];
  try {
    for (let k = 0; k < art.paras.length; k++) {
      if (my !== rdAbort) return;
      $("rdState").innerHTML = SPIN + `Traduco in ${esc(Lx.LANGS[S.lang])}: paragrafo ${k + 1} di ${art.paras.length}`;
      const [t] = await Lx.translate([art.paras[k]], src, S.lang);
      ps[k].textContent = t; ps[k].classList.remove("pend");
    }
    $("rdState").textContent = "Tradotto in automatico sul telefono. In caso di dubbio fa fede la pagina originale.";
  } catch (x) { console.error(x); $("rdState").textContent = "Traduzione interrotta. Riprova."; }
}
function closeReader() { rdAbort++; $("reader").hidden = true; document.body.style.overflow = ""; }
$("rdClose").addEventListener("click", closeReader);
addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("reader").hidden) closeReader(); });

(async () => { await loadIndex(); route(); checkUpdate(); setTimeout(autoRefresh, 1500); })();

$("trAll").addEventListener("click", translateAll);
$("origAll").addEventListener("click", () => {
  if (!cur) return;
  live(cur.doc, cur.st).filter(foreign).forEach((i) => { S.orig[i.id] = true; });
  save(); render(); $("aiState").textContent = "Notizie mostrate nella lingua originale.";
});

$("minPct").addEventListener("input", (e) => { if (!cur) return; cur.st.minPct = +e.target.value; $("minPctV").textContent = e.target.value + "%"; save(); });

$("field").addEventListener("change", (e) => {
  if (!cur) return;
  const st = cur.st, F3 = FIELDS[e.target.value];
  st.field = e.target.value;
  st.src.studi = !!F3?.studi; st.src.trial = !!F3?.trial;
  document.querySelectorAll("[data-src]").forEach((c) => { c.checked = st.src[c.dataset.src] !== false; });
  st.kwEnKey = ""; rank(cur.doc, st); save();
  $("asideMed").hidden = st.field !== "medicina";
  toast("Campo cambiato: " + (F3?.label || "Altro / generale"), null);
});

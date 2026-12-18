// News finder: app gratuita e indipendente.
// I dati arrivano da data/*.json, aggiornati ogni mattina dalla ricerca automatica (scanner/scan.py).
// Il motore che capisce il contesto gira sul telefono (Transformers.js + multilingual-e5-small):
// niente servizi a pagamento, e la descrizione scritta dall'utente non lascia il dispositivo.

const TJS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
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
  ["drug", "Farmaci e biomateriali"], ["bci", "Interfacce cervello-computer"], ["riab", "Riabilitazione"], ["altro", "Altro"]];
const CAT = Object.fromEntries(CATS);
const EV = { a: ["ev-a", "Disponibile"], t: ["ev-t", "Trial aperto"], b: ["ev-b", "Studio sull'uomo"], r: ["ev-r", "Revisione"], c: ["ev-c", "Laboratorio"], n: ["ev-n", "Notizia"] };

const $ = (i) => document.getElementById(i);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const okUrl = (u) => typeof u === "string" && /^https:\/\//.test(u);
const fmt = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ""); return m ? new Date(+m[1], m[2] - 1, +m[3]).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" }) : ""; };
const slug = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "argomento";

// ---------------------------------------------------------------- state (solo su questo dispositivo)
const base = { del: [], arch: [], read: [], open: [], deep: [], topics: {}, local: [] };
let S;
try { S = Object.assign(structuredClone(base), JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { S = structuredClone(base); }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* pieno o non disponibile */ } };
const toggle = (arr, id) => { const i = arr.indexOf(id); i < 0 ? arr.push(id) : arr.splice(i, 1); };

let INDEX = [];
const DOCS = {};
let cur = null; // {meta, doc, st}
let cat = "all", view = "news", country = "all", sort = "date", busy = false, lastUndo = null;

const KIND = { studio: "studi", trial: "trial", notizia: "notizie" };
const defaultSources = (meta) => meta?.sources ? { ...meta.sources } : { notizie: true, video: true, studi: !!meta?.medical, trial: !!meta?.medical };
const COUNTRY = { Italy: "Italia", "United States": "Stati Uniti", "United Kingdom": "Regno Unito", France: "Francia", Germany: "Germania", Spain: "Spagna", Switzerland: "Svizzera", Japan: "Giappone", Canada: "Canada", Australia: "Australia", China: "Cina", India: "India" };
let TRUSTED = null;
const trusted = (d) => { d = (d || "").toLowerCase().replace(/^www\./, ""); return (TRUSTED || []).some((t) => d === t || d.endsWith("." + t)); };

function tState(id, meta) {
  const st = (S.topics[id] ??= {});
  st.src ??= defaultSources(meta);
  st.kw ??= [...(meta?.keywords || [])];
  st.desc ??= "";
  st.found ??= [];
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

// calcola pertinenza e collegamenti usando i vettori salvati (non serve scaricare di nuovo il motore)
function rank(doc, st) {
  st.rel = {};
  const q = st.qv ? unpack(st.qv) : null, sv = (st.sv || []).map(unpack);
  const items = allItems(doc, st);
  const raw = items.map((it) => {
    const v = vecOf(it), hits = kwHits(it, st.kw);
    let s = 0, best = -1, bs = -1;
    if (q && v) {
      s = dot(q, v);
      sv.forEach((x, k) => { const d = dot(x, v); if (d > bs) { bs = d; best = k; } });
      s = 0.6 * s + 0.4 * bs;
    }
    s += Math.min(hits.length, 3) * 0.012;
    return { it, s, best, hits };
  });
  if (!q) { raw.forEach((r) => { if (r.hits.length) st.rel[r.it.id] = { punteggio: null, hits: r.hits }; }); return; }
  const xs = raw.map((r) => r.s), lo = Math.min(...xs), hi = Math.max(...xs);
  raw.forEach((r) => {
    const p = hi > lo ? Math.round(((r.s - lo) / (hi - lo)) * 100) : 50;
    st.rel[r.it.id] = { punteggio: p, frase: r.best >= 0 ? st.sents[r.best] : "", hits: r.hits };
  });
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
    const vecs = await embedTexts(["query: " + st.desc, ...st.sents.map((s) => "query: " + s)]);
    st.qv = packF(vecs[0]);
    st.sv = vecs.slice(1).map(packF);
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

// notizie trovate dal telefono (senza vettore precalcolato): calcola il vettore qui
async function ensureVectors() {
  const need = allItems(cur.doc, cur.st).filter((i) => !i.e);
  if (!need.length) return;
  const vecs = await embedTexts(need.map((i) => "passage: " + [i.title_orig || i.title, i.sum_orig || i.sum].join(". ")));
  need.forEach((i, k) => { i.e = packF(vecs[k]); });
  save();
}

// ---------------------------------------------------------------- ricerca dal telefono
async function liveSearch() {
  const st = cur.st, meta = cur.meta;
  const terms = (st.kw.length ? st.kw : [meta.name]).slice(0, 8);
  const since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const q = "(" + terms.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ") + `) AND SRC:MED AND FIRST_PDATE:[${since} TO ${new Date().toISOString().slice(0, 10)}]`;
  const known = new Set(allItems(cur.doc, st).map((i) => i.id));
  const out = [];
  const errors = [];
  if (st.src.notizie) {
    $("bStep").textContent = "Cerco notizie da fonti autorevoli…";
    try {
      if (!TRUSTED) TRUSTED = (await getData("sources.json")).trusted_news_domains;
      const gq = "(" + terms.filter((t) => t.length > 3).map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ") + ") (sourcelang:italian OR sourcelang:english)";
      const r = await fetch("https://api.gdeltproject.org/api/v2/doc/doc?" + new URLSearchParams({ query: gq, mode: "artlist", format: "json", maxrecords: "75", timespan: "1month", sort: "datedesc" }));
      const j = await r.json();
      for (const a of j.articles || []) {
        if (!trusted(a.domain) || !okUrl(a.url)) continue;
        const id = "news-" + a.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 70);
        if (known.has(id) || out.some((o) => o.id === id)) continue;
        const d = /^(\d{4})(\d{2})(\d{2})/.exec(a.seendate || "");
        const c = COUNTRY[a.sourcecountry] || a.sourcecountry || "";
        out.push({ id, kind: "notizia", found: true, date: d ? `${d[1]}-${d[2]}-${d[3]}` : "", cat: catOf(a.title.toLowerCase()), ev: "n", country: c, countries: c ? [c] : [],
          title: a.title, sum: "", lang: a.language === "Italian" ? "it" : "en", you: "Notizia da una fonte autorevole. Apri il sito per leggere tutti i dettagli.",
          url: a.url, site: a.domain, orig: a.domain, people: [], refs: [], contacts: [], tags: [] });
      }
    } catch (e) { errors.push("notizie"); console.warn(e); }
  }
  if (st.src.studi) { $("bStep").textContent = "Cerco tra gli articoli scientifici…";
  try {
    const r = await fetch("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + new URLSearchParams({ query: q, format: "json", resultType: "core", pageSize: "25", sort: "FIRST_PDATE desc" }));
    const j = await r.json();
    for (const x of j.resultList?.result || []) {
      const id = "pmc-" + x.id;
      if (known.has(id) || !x.title || !x.abstractText) continue;
      const pt = (x.pubTypeList?.pubType || []).join(" ").toLowerCase();
      const mesh = (x.meshHeadingList?.meshHeading || []).map((m) => m.descriptorName);
      const low = (x.title + " " + x.abstractText).toLowerCase();
      const ev = /review|meta-analysis/.test(pt) ? "r" : /\b(mice|mouse|rats?|murine|in vitro|organoids?)\b/.test(low) && !mesh.includes("Humans") ? "c" : "b";
      const abs = x.abstractText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      out.push({ id, kind: "studio", found: true, date: (x.firstPublicationDate || "").slice(0, 10), cat: catOf(low), ev, country: "", countries: [],
        title: x.title.replace(/<[^>]+>/g, "").replace(/\.$/, ""), sum: abs.slice(0, 420) + (abs.length > 420 ? "…" : ""), lang: "en",
        you: "Trovato ora dal telefono: titolo e sintesi sono in inglese. La ricerca di domani mattina lo tradurrà in italiano.",
        url: x.doi ? "https://doi.org/" + x.doi : `https://europepmc.org/article/MED/${x.id}`, site: "Articolo scientifico", orig: x.journalInfo?.journal?.title || "",
        people: [], refs: x.pmid ? [["Scheda PubMed", `https://pubmed.ncbi.nlm.nih.gov/${x.pmid}/`]] : [], contacts: [], tags: (x.keywordList?.keyword || []).slice(0, 8) });
    }
  } catch (e) { errors.push("articoli"); console.warn(e); }
  }
  if (st.src.trial) { $("bStep").textContent = "Cerco trial clinici aperti…";
  try {
    const cond = meta.trial_condition || terms[0];
    const r = await fetch("https://clinicaltrials.gov/api/v2/studies?" + new URLSearchParams({ "query.term": terms.slice(0, 4).join(" OR "), ...(meta.trial_condition ? { "query.cond": cond } : {}), "filter.overallStatus": "RECRUITING,NOT_YET_RECRUITING", sort: "LastUpdatePostDate:desc", pageSize: "15", format: "json" }));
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
  return { out, errors };
}
function catOf(t) {
  const rx = [["bci", /brain[- ]computer|\bbci\b|neuroprosthe/], ["stim", /stimulat|neuromodulat|epidural|transcutaneous/], ["exo", /exoskelet|robot/], ["cell", /stem cell|ipsc|cell therap|transplant/], ["drug", /antibod|drug|molecul|peptide|inhibitor|hydrogel|scaffold/], ["riab", /rehabilit|training|exercise|gait/]];
  return (rx.find(([, r]) => r.test(t)) || ["altro"])[0];
}

async function searchNow() {
  if (busy || !cur) return;
  setBusy(true, "Ricerca in corso: può volerci qualche secondo", "se");
  try {
    const { out, errors } = await liveSearch();
    cur.st.found = out.concat(cur.st.found).slice(0, 80);
    if (cur.st.qv && out.length) {
      $("bStep").textContent = "Collego le notizie al tuo contesto…";
      try { await engine(); await ensureVectors(); } catch { /* senza motore: si ordina per parole chiave */ }
    }
    rank(cur.doc, cur.st);
    save();
    const msg = out.length ? (out.length === 1 ? 'Trovata 1 nuova notizia, segnata "Trovata ora".' : `Trovate ${out.length} nuove notizie, segnate "Trovata ora".`) : "Nessuna novità rispetto alla ricerca di stamattina.";
    setBusy(false, msg + (errors.length ? ` Alcune fonti non hanno risposto (${errors.join(", ")}).` : ""));
    render();
  } catch (e) {
    console.error(e);
    setBusy(false, "La ricerca non è riuscita. Riprova tra poco.");
  }
}

// ---------------------------------------------------------------- data
async function loadIndex() {
  try { INDEX = await getData("index.json"); } catch { INDEX = []; }
  const last = INDEX.map((t) => t.updated).filter(Boolean).sort().pop();
  const when = last ? new Date(last).toLocaleString("it-IT", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
  $("upd").textContent = when ? "Ultima ricerca: " + when : "";
  $("fUpd").textContent = when ? `La ricerca automatica gira ogni mattina. Ultimo aggiornamento: ${when}.` : "";
}
async function loadDoc(id) {
  if (DOCS[id]) return DOCS[id];
  DOCS[id] = await getData(`${encodeURIComponent(id)}.json`);
  return DOCS[id];
}
const metaOf = (id) => INDEX.find((t) => t.id === id) || S.local.find((t) => t.id === id);
const allItems = (doc, st) => (doc?.items || []).concat((st.found || []).filter((f) => !(doc?.items || []).some((i) => i.id === f.id)))
  .filter((i) => st.src?.[KIND[i.kind] || "notizie"] !== false);
const live = (doc, st) => allItems(doc, st).filter((i) => !S.del.includes(i.id) && !S.arch.includes(i.id));

// ---------------------------------------------------------------- render
function home() {
  const all = INDEX.map((t) => ({ ...t, server: true })).concat(S.local);
  $("topics").innerHTML = all.map((t) => {
    const st = tState(t.id, t);
    return `<a class="topic" href="#${esc(t.id)}">
<span class="new">${t.server ? esc(t.count) + " notizie · " + esc(t.videos) + " video" : "Argomento tuo"}</span>
<h2>${esc(t.name)}</h2>
${st.desc ? `<div class="note">${esc(st.desc.length > 140 ? st.desc.slice(0, 140) + "…" : st.desc)}</div>` : ""}
<div class="kws">${esc(st.kw.join(" · ") || "Nessuna parola chiave")}</div>
<div class="note">${t.latest ? "Ultima novità: " + fmt(t.latest) : t.server ? "" : "Premi Cerca novità adesso per trovare le prime notizie"}</div></a>`;
  }).join("") + `<div class="topic add"><h2>Nuovo argomento</h2><form id="newT"><input id="ntName" placeholder="Nome, es. Sclerosi multipla" aria-label="Nome dell'argomento" required><textarea id="ntDesc" rows="3" placeholder="Descrivi la situazione e cosa cerchi" aria-label="Descrizione"></textarea><input id="ntKw" placeholder="Parole chiave separate da virgola (meglio anche in inglese)" aria-label="Parole chiave"><select id="ntType" aria-label="Tipo di argomento"><option value="med">Salute e medicina: notizie, studi scientifici e trial</option><option value="gen">Altro tema: notizie e video</option></select><button class="btn pri" type="submit">Crea argomento</button></form>
<p class="note">Un argomento tuo si aggiorna quando premi Cerca novità adesso. Per la ricerca automatica di ogni mattina chiedi a chi gestisce l'app di aggiungerlo.</p></div>`;
}

function kw() {
  const st = cur.st;
  $("kw").innerHTML = st.kw.map((k, i) => `<span class="chip">${esc(k)}<button type="button" data-k="${i}" aria-label="Togli ${esc(k)}">×</button></span>`).join("") +
    `<form class="kwadd" id="kwF"><input id="kwIn" placeholder="Aggiungi parola chiave" aria-label="Aggiungi parola chiave"><button class="btn sm pri" type="submit">Aggiungi</button></form>`;
  $("onlyKw").checked = !!st.onlyKw;
}

function stats() {
  const { doc, st } = cur, p = allItems(doc, st);
  const vids = st.src.video ? (doc?.videos || []).length : 0;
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
<h3 style="margin:0"><button type="button" class="head" data-a="open" aria-expanded="${open}"><span style="flex:1;display:block"><span class="meta">${rd ? "" : '<span class="unread-dot" aria-hidden="true"></span><strong style="color:var(--acc)">Da leggere</strong>'}${hl ? '<span class="pin">Novità principale</span>' : ""}${i.found ? '<span class="found">Trovata ora</span>' : ""}${relW ? `<span class="rel">${relW} · ${r.punteggio}/100</span>` : ""}<span class="tag ${ev[0]}">${ev[1]}</span><span>${esc(i.kind === "trial" ? "Trial" : CAT[i.cat] || "Altro")}</span>${i.country ? `<span>${esc(i.country)}</span>` : ""}<span>${fmt(i.date)}</span></span><span style="display:block;font-size:20px;margin-top:6px">${esc(i.title)}</span></span><span class="chev" aria-hidden="true">⌄</span></button></h3>
${open ? `<div class="body">${i.title_orig && i.title_orig !== i.title ? `<p class="orig">Titolo originale: ${esc(i.title_orig)}</p>` : ""}${i.sum ? `<p>${esc(i.sum)}</p>` : ""}
${i.status ? `<p><strong>${esc(i.status)}</strong>${i.phase ? " · " + esc(i.phase) : ""}${i.countries?.length ? " · Paesi: " + esc(i.countries.slice(0, 8).join(", ")) : ""}</p>` : ""}
${r?.frase || r?.hits?.length ? `<div class="why"><strong>Perché ti riguarda</strong>${r.frase ? `È vicina a quello che hai scritto: «${esc(r.frase)}».` : ""}${r.hits?.length ? ` Contiene le tue parole chiave: ${esc(r.hits.join(", "))}.` : ""}</div>` : ""}
${linked.length ? `<p class="links">Collegata a: ${linked.map((x) => `<a href="#${esc(cur.meta.id)}" data-go="${esc(x.id)}">${esc(x.title)}</a>`).join(" · ")}</p>` : ""}
<div class="you"><strong>Cosa significa per te</strong>${esc(i.you)}</div><p class="note">${i.orig ? "Pubblicato da " + esc(i.orig) + " · " : ""}Fonte: ${esc(i.site)}</p>
<div class="acts">
<button class="btn sm" data-a="deep" aria-expanded="${deep}">${deep ? "Chiudi approfondimento" : "Approfondisci"}</button>
${okUrl(i.url) ? `<a class="btn sm" href="${esc(i.url)}" target="_blank" rel="noopener">Vai al sito ↗</a><button class="btn sm" data-a="share">Condividi</button>` : ""}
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
  if (view === "set") { kw(); ctx(); $("desc").value = cur.st.desc || ""; document.querySelectorAll("[data-src]").forEach((c) => { c.checked = cur.st.src[c.dataset.src] !== false; }); return; }
  const { doc, st } = cur;
  if (view === "video") {
    const vids = (st.src.video ? doc?.videos || [] : []).slice().sort((a, b) => String(b.date).localeCompare(a.date));
    $("list").innerHTML = vids.length ? `<div class="vids">${vids.map((v) => `<a class="vid" href="${esc(v.url)}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit">
<div class="thumb">${okUrl(v.thumb) ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ""}<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="27" fill="#ff5a36"/><path d="M23 18v20l16-10z" fill="#fff"/></svg><span>${esc(v.kind || "Video")}</span></div>
<div class="b"><div class="meta">${esc(v.by)} · ${esc(v.when) || fmt(v.date)}</div><h3>${esc(v.title || v.title_orig)}</h3>${v.about ? `<p class="note" style="margin:0">${esc(v.about)}</p>` : ""}</div></a>`).join("")}</div><p class="note">I video si aprono sul sito che li pubblica.</p>`
      : '<div class="empty">Ancora nessun video per questo argomento.</div>';
    return;
  }
  const q = $("q").value.trim().toLowerCase();
  const sc = (i) => st.rel?.[i.id]?.punteggio ?? (st.rel?.[i.id]?.hits?.length ? 50 + st.rel[i.id].hits.length : -1);
  const rows = allItems(doc, st).filter((i) => !S.del.includes(i.id) && (view === "arch") === S.arch.includes(i.id) &&
    (cat === "all" || (cat === "trial" ? i.kind === "trial" : i.cat === cat && i.kind !== "trial")) &&
    (country === "all" || i.country === country || (i.countries || []).includes(country)) &&
    (!st.onlyKw || kwHits(i, st.kw).length) &&
    (!q || [i.title, i.title_orig, i.sum, (i.people || []).join(" "), (i.tags || []).join(" ")].join(" ").toLowerCase().includes(q)))
    .sort((a, b) => { const d = String(b.date).localeCompare(a.date), ra = S.read.includes(a.id), rb = S.read.includes(b.id);
      return sort === "rel" ? sc(b) - sc(a) || d : sort === "unread" ? (ra - rb) || d : sort === "read" ? (rb - ra) || d : d; });
  const plain = view === "news" && cat === "all" && country === "all" && !q;
  const shown = rows.slice(0, 150);
  $("list").innerHTML = shown.length ? shown.map((i, n) => card(i, plain && n === 0)).join("") + (rows.length > shown.length ? `<p class="note">Mostrate le prime 150 di ${rows.length}. Usa i filtri o la ricerca per vedere le altre.</p>` : "")
    : `<div class="empty">${view === "arch" ? "L'archivio è vuoto. Usa Archivia su una notizia per conservarla qui." : allItems(doc, st).length ? "Nessuna notizia con questi filtri." : "Ancora nessuna notizia. Premi Cerca novità adesso."}</div>`;
}

function filters() {
  const P = allItems(cur.doc, cur.st);
  $("tabs").innerHTML = CATS.filter(([k]) => k === "all" || P.some((i) => (k === "trial" ? i.kind === "trial" : i.cat === k && i.kind !== "trial"))).map(([k, l]) => `<button type="button" data-c="${k}" aria-pressed="${k === cat}">${l}</button>`).join("");
  $("country").innerHTML = `<option value="all">Tutto il mondo</option>` + [...new Set(P.flatMap((i) => i.countries?.length ? i.countries : [i.country]).filter(Boolean))].sort().map((c) => `<option ${c === country ? "selected" : ""}>${esc(c)}</option>`).join("");
  $("sort").value = sort;
}

function render() { if (!cur) return; stats(); filters(); list(); }

async function route() {
  const id = decodeURIComponent(location.hash.slice(1));
  const meta = id && id !== "home" ? metaOf(id) : null;
  $("hHome").hidden = $("vHome").hidden = !!meta; $("hTopic").hidden = $("vTopic").hidden = !meta;
  if (!meta) { cur = null; home(); return; }
  const st = tState(meta.id, meta);
  let doc = null;
  if (INDEX.some((t) => t.id === meta.id)) { try { doc = await loadDoc(meta.id); } catch { $("aiState").textContent = "Non riesco a caricare le notizie. Controlla la connessione."; } }
  cur = { meta: { ...meta, ...(doc?.topic || {}) }, doc, st };
  $("tTitle").textContent = meta.name;
  $("asideMed").hidden = !(cur.meta.medical ?? (st.src.studi || st.src.trial));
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
  $("asideMed").hidden = !(cur.meta.medical ?? (cur.st.src.studi || cur.st.src.trial));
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
    const med = $("ntType").value === "med";
    S.local.push({ id, name, medical: med, sources: { notizie: true, video: true, studi: med, trial: med }, keywords: $("ntKw").value.split(",").map((s) => s.trim()).filter(Boolean) });
    const st = tState(id, S.local.at(-1)); st.desc = $("ntDesc").value.trim(); save(); e.target.reset(); location.hash = id;
  }
  if (e.target.id === "kwF") { const v = $("kwIn").value.trim(); if (v && !cur.st.kw.includes(v)) { cur.st.kw.push(v); rank(cur.doc, cur.st); save(); kw(); $("kwIn").focus(); } }
});
$("list").addEventListener("click", async (e) => {
  const g = e.target.closest("a[data-go]");
  if (g) { e.preventDefault(); const tg = g.dataset.go; if (!S.open.includes(tg)) { S.open.push(tg); if (!S.read.includes(tg)) S.read.push(tg); save(); list(); } const el = $("n-" + tg); if (el) { el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); el.querySelector(".head")?.focus({ preventScroll: true }); } return; }
  const b = e.target.closest("button[data-a]"); if (!b) return;
  const id = b.closest(".card").dataset.id, a = b.dataset.a, it = allItems(cur.doc, cur.st).find((i) => i.id === id);
  if (a === "open") { toggle(S.open, id); if (S.open.includes(id) && !S.read.includes(id)) S.read.push(id); }
  if (a === "deep") toggle(S.deep, id);
  if (a === "read") toggle(S.read, id);
  if (a === "arch") { const was = S.arch.includes(id); toggle(S.arch, id); toast(was ? "Riportata tra le notizie" : "Notizia archiviata", () => toggle(S.arch, id)); }
  if (a === "del") { S.del.push(id); toast("Notizia eliminata", () => S.del.splice(S.del.indexOf(id), 1)); }
  if (a === "share") {
    try { if (navigator.share) await navigator.share({ title: it.title, url: it.url }); else { await navigator.clipboard.writeText(it.url); toast("Link copiato", null); } } catch { /* annullato */ }
    return;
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
async function checkUpdate() {
  if (!NATIVE) return;
  try {
    const last = +(localStorage.getItem("nf-upcheck") || 0);
    if (Date.now() - last < 6 * 36e5 && !localStorage.getItem("nf-upnew")) return;
    const mine = (await (await fetch("version.json")).json()).build;
    const rel = await (await fetch("https://api.github.com/repos/G1thub123-pippo/News-finder/releases/latest")).json();
    const latest = +String(rel.tag_name || "").split(".").pop();
    localStorage.setItem("nf-upcheck", String(Date.now()));
    if (latest > mine) { localStorage.setItem("nf-upnew", "1"); $("upbar").hidden = false; } else localStorage.removeItem("nf-upnew");
  } catch { /* senza rete: riprovo la prossima volta */ }
}
$("upClose").addEventListener("click", () => { $("upbar").hidden = true; localStorage.setItem("nf-upcheck", String(Date.now())); localStorage.removeItem("nf-upnew"); });

(async () => { await loadIndex(); route(); checkUpdate(); })();

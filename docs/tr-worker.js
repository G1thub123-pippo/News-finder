// Traduttore in sottofondo: gira in un "worker", separato dallo schermo,
// così l'app resta utilizzabile mentre traduce.
const TJS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
const loaded = {};

async function load(pair, id) {
  if (loaded[pair]) return loaded[pair];
  const { pipeline } = await import(TJS);
  const files = {};
  loaded[pair] = pipeline("translation", `Xenova/opus-mt-${pair}`, {
    dtype: "q8",
    progress_callback: (p) => {
      if (p.status === "progress" && p.total) {
        files[p.file] = [p.loaded, p.total];
        const v = Object.values(files);
        postMessage({ id, progress: [v.reduce((a, b) => a + b[0], 0), v.reduce((a, b) => a + b[1], 0)] });
      }
    },
  });
  try { return await loaded[pair]; } catch (e) { delete loaded[pair]; throw e; }
}

async function translate(pair, texts, id) {
  const t = await load(pair, id);
  const out = [];
  for (let i = 0; i < texts.length; i++) {
    const s = texts[i];
    if (!s || !s.trim()) { out.push(s); continue; }
    // testi lunghi: si traducono a pezzi (paragrafi, poi gruppi di frasi) per non perdere parti
    const paras = s.split(/\n\s*\n/);
    const done = [];
    for (const para of paras) {
      const parts = para.length > 450 ? para.split(/(?<=[.!?])\s+/) : [para];
      const res = [];
      for (let k = 0; k < parts.length; k += 3) {
        const chunk = parts.slice(k, k + 3).join(" ");
        if (!chunk.trim()) continue;
        const r = await t(chunk, { max_new_tokens: 400 });
        res.push(r[0]?.translation_text || chunk);
      }
      done.push(res.join(" "));
    }
    out.push(done.join("\n\n"));
    postMessage({ id, step: [i + 1, texts.length] });
  }
  return out;
}

onmessage = async ({ data }) => {
  const { id, op, pair, texts } = data;
  try {
    if (op === "load") { await load(pair, id); postMessage({ id, ok: true }); }
    if (op === "drop") { delete loaded[pair]; postMessage({ id, ok: true }); }
    if (op === "tr") postMessage({ id, ok: true, out: await translate(pair, texts, id) });
  } catch (e) {
    postMessage({ id, error: String(e?.message || e) });
  }
};

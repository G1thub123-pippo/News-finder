"""News finder: ricerca quotidiana gratuita.

Per ogni argomento in config/topics.json:
  1. cerca articoli scientifici recenti su Europe PMC (che include PubMed),
  2. cerca trial clinici che reclutano su ClinicalTrials.gov,
  3. cerca notizie su Google News e tiene solo quelle di domini autorevoli (config/sources.json),
  4. cerca video recenti sui canali YouTube autorevoli,
  5. traduce titoli e sintesi in italiano e calcola il "significato" di ogni notizia
     con un modello linguistico gratuito che gira qui, senza servizi a pagamento,
  6. scrive docs/data/<argomento>.json, letto dall'app.

Uso: python scanner/scan.py [--no-models]
"""
import base64
import datetime as dt
import email.utils
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
UA = "NewsFinder/1.0 (open-source news digest)"
TODAY = dt.date.today()
KEEP_DAYS = 400
MAX_ITEMS = 220
USE_MODELS = "--no-models" not in sys.argv

COUNTRY_IT = {
    "Italy": "Italia", "United States": "Stati Uniti", "Switzerland": "Svizzera", "France": "Francia", "Germany": "Germania",
    "Spain": "Spagna", "United Kingdom": "Regno Unito", "Japan": "Giappone", "China": "Cina", "Canada": "Canada",
    "Netherlands": "Paesi Bassi", "Belgium": "Belgio", "Austria": "Austria", "Sweden": "Svezia", "Denmark": "Danimarca",
    "Norway": "Norvegia", "Finland": "Finlandia", "Australia": "Australia", "Korea, Republic of": "Corea del Sud",
    "South Korea": "Corea del Sud", "Israel": "Israele", "Brazil": "Brasile", "India": "India", "Iran": "Iran",
    "Iran, Islamic Republic of": "Iran", "Turkey": "Turchia", "Türkiye": "Turchia", "Poland": "Polonia", "Portugal": "Portogallo",
    "Greece": "Grecia", "Ireland": "Irlanda", "Czechia": "Repubblica Ceca", "Mexico": "Messico", "Egypt": "Egitto",
    "Taiwan": "Taiwan", "Singapore": "Singapore", "Russia": "Russia", "Russian Federation": "Russia", "Hong Kong": "Hong Kong",
    "Saudi Arabia": "Arabia Saudita", "Thailand": "Thailandia", "Pakistan": "Pakistan", "Argentina": "Argentina",
}
COUNTRY_HINTS = {k.lower(): v for k, v in COUNTRY_IT.items()}
COUNTRY_HINTS.update({"usa": "Stati Uniti", "u.s.a": "Stati Uniti", "uk": "Regno Unito", "england": "Regno Unito",
                      "scotland": "Regno Unito", "p.r. china": "Cina", "korea": "Corea del Sud", "the netherlands": "Paesi Bassi"})
US_STATES = ("Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|"
             "Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|"
             "New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|"
             "South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming")

CATS = [
    ("bci", r"brain[- ]computer|brain[- ]machine|\bbci\b|interfaccia cervello|neuroprosthe|neuroprotesi|intracortical"),
    ("stim", r"stimulat|stimolaz|neuromodulat|epidural|transcutaneous|transcutane|electrical|elettric"),
    ("exo", r"exoskelet|esoschel|robot|wearable|orthos|ortesi"),
    ("cell", r"stem cell|staminal|ipsc|cell therap|terapia cellulare|transplant|trapiant|schwann|mesenchymal|mesenchimal|organoid"),
    ("drug", r"antibod|anticorp|drug|farmac|molecul|peptide|inhibitor|inibitor|compound|riluzole|nvg-|gene therap|terapia genica|nanopartic|hydrogel|biomaterial|scaffold"),
    ("riab", r"rehabilit|riabilit|training|exercise|physiotherap|fisioterap|gait|locomotor"),
]

STRIP_TAGS = re.compile(r"<[^>]+>")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def get(url, tries=3, accept="application/json"):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 + 3 * i)
    raise RuntimeError(f"{url}: {last}")


def clean(s):
    s = html.unescape(STRIP_TAGS.sub(" ", s or ""))
    return re.sub(r"\s+", " ", s).strip()


def sentences(s):
    return [x.strip() for x in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", s) if x.strip()]


def short_summary(abstract, limit=420):
    a = clean(abstract)
    m = re.search(r"\b(CONCLUSIONS?|INTERPRETATION|SIGNIFICANCE)\s*:?\s*(.+)", a, re.I)
    if m and len(m.group(2)) > 60:
        body = m.group(2)
    else:
        body = re.sub(r"^(BACKGROUND|INTRODUCTION|OBJECTIVES?|PURPOSE|AIMS?)\s*:?\s*", "", a, flags=re.I)
    out = ""
    for s in sentences(body):
        if len(out) + len(s) > limit and out:
            break
        out = (out + " " + s).strip()
    return out[:limit + 80]


def category(text):
    t = text.lower()
    for cid, rx in CATS:
        if re.search(rx, t):
            return cid
    return "altro"


def country_from_text(text):
    t = (text or "").lower()
    for k in sorted(COUNTRY_HINTS, key=len, reverse=True):
        if re.search(r"(^|[\s,;(])" + re.escape(k) + r"($|[\s,.;)])", t):
            return COUNTRY_HINTS[k]
    if re.search(r"\b(" + US_STATES + r")\b", text or ""):
        return "Stati Uniti"
    return ""


def must_match(topic, text):
    t = " " + (text or "").lower() + " "
    return any(m in t for m in topic.get("must_terms", []))


# ---------------------------------------------------------------- sources

def europepmc(topic, since):
    q = f"({topic['literature_query']}) AND SRC:MED AND FIRST_PDATE:[{since} TO {TODAY}]"
    url = "https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + urllib.parse.urlencode(
        {"query": q, "format": "json", "resultType": "core", "pageSize": 100})
    res = json.loads(get(url, tries=4))["resultList"]["result"]
    res.sort(key=lambda r: r.get("firstPublicationDate", ""), reverse=True)
    res = res[:60]
    out = []
    for r in res:
        title = clean(r.get("title", "")).rstrip(".")
        abstract = clean(r.get("abstractText", ""))
        if not title or not abstract:
            continue
        pubtypes = [p.lower() for p in (r.get("pubTypeList") or {}).get("pubType", [])]
        if any(x in pubtypes for x in ("erratum", "published erratum", "comment", "editorial", "letter", "retraction of publication", "retracted publication")):
            continue
        mesh = [m.get("descriptorName", "") for m in (r.get("meshHeadingList") or {}).get("meshHeading", [])]
        kws = (r.get("keywordList") or {}).get("keyword", [])
        authors = (r.get("authorList") or {}).get("author", [])
        text = f"{title} {abstract}"
        low = text.lower()
        human = "Humans" in mesh or re.search(r"\b(patients?|participants?|individuals with|persons? with|people with|subjects)\b", low)
        animal = (("Animals" in mesh and "Humans" not in mesh) or
                  re.search(r"\b(mice|mouse|rats?|murine|rodent|porcine|canine|zebrafish|in vitro|organoids?|primates?)\b", low))
        if any("review" in p or "meta-analysis" in p for p in pubtypes):
            ev = "r"
        elif animal and not ("Humans" in mesh):
            ev = "c"
        elif human:
            ev = "b"
        else:
            ev = "c"
        people, contacts, aff_all = [], [], []
        for idx in sorted({0, len(authors) - 1}) if authors else []:
            a = authors[idx]
            affs = [x.get("affiliation", "") for x in (a.get("authorAffiliationDetailsList") or {}).get("authorAffiliation", [])]
            aff = affs[0] if affs else ""
            aff_all += affs
            role = "primo autore" if idx == 0 else "ultimo autore (di solito chi guida il gruppo)"
            aff_short = re.sub(r"\s*Electronic address:.*", "", aff).strip(" .")
            people.append(f"{a.get('fullName', '')}: {role}" + (f", {aff_short[:160]}" if aff_short else ""))
        for aff in aff_all + [r.get("affiliation", "")]:
            for em in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", aff or ""):
                em = em.rstrip(".")
                if em not in [c[1] for c in contacts]:
                    contacts.append(["Email pubblicata nell'articolo", em])
        country = country_from_text(" ".join(aff_all) or r.get("affiliation", ""))
        doi, pmid = r.get("doi"), r.get("pmid")
        refs = []
        if doi:
            refs.append(["Articolo (DOI)", f"https://doi.org/{doi}"])
        if pmid:
            refs.append(["Scheda PubMed", f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/"])
        refs.append(["Europe PMC", f"https://europepmc.org/article/{r.get('source', 'MED')}/{r.get('id')}"])
        journal = ((r.get("journalInfo") or {}).get("journal") or {}).get("title", "")
        out.append({
            "id": f"pmc-{r.get('id')}", "kind": "studio", "date": (r.get("firstPublicationDate") or "")[:10],
            "cat": category(text), "ev": ev, "country": country, "countries": [country] if country else [],
            "title_orig": title, "sum_orig": short_summary(abstract), "lang": "en",
            "url": refs[0][1], "site": "Articolo scientifico", "orig": journal,
            "people": people, "refs": refs, "contacts": contacts[:3],
            "tags": list(dict.fromkeys([k for k in kws if len(k) < 50] + [m for m in mesh if m not in ("Humans", "Animals", "Male", "Female", "Adult", "Middle Aged", "Aged", "Mice", "Rats")]))[:12],
        })
    return out


def ctgov(topic):
    url = "https://clinicaltrials.gov/api/v2/studies?" + urllib.parse.urlencode({
        "query.cond": topic["trial_condition"], "filter.overallStatus": "RECRUITING,NOT_YET_RECRUITING",
        "sort": "LastUpdatePostDate:desc", "pageSize": 60, "format": "json"})
    studies = json.loads(get(url)).get("studies", [])
    out = []
    for s in studies:
        p = s.get("protocolSection", {})
        idm, st, de = p.get("identificationModule", {}), p.get("statusModule", {}), p.get("descriptionModule", {})
        arms, cl, sp = p.get("armsInterventionsModule", {}), p.get("contactsLocationsModule", {}), p.get("sponsorCollaboratorsModule", {})
        design = p.get("designModule", {})
        nct = idm.get("nctId")
        title = clean(idm.get("briefTitle", ""))
        summary = clean(de.get("briefSummary", ""))
        if not nct or not title:
            continue
        locs = cl.get("locations", []) or []
        countries = list(dict.fromkeys(COUNTRY_IT.get(l.get("country", ""), l.get("country", "")) for l in locs if l.get("country")))
        country = "Italia" if "Italia" in countries else (countries[0] if countries else "")
        interventions = [f"{i.get('name', '')}" for i in arms.get("interventions", []) or []]
        phases = [ph.replace("PHASE", "fase ").replace("EARLY_", "iniziale ").replace("NA", "non applicabile") for ph in design.get("phases", []) or []]
        contacts = []
        for c in cl.get("centralContacts", []) or []:
            label = "Contatto dello studio: " + (c.get("name") or "")
            if c.get("phone"):
                label += f" (tel. {c['phone']})"
            if c.get("email"):
                contacts.append([label, c["email"]])
        italian = [l for l in locs if l.get("country") == "Italy"]
        for l in (italian or locs)[:4]:
            for c in (l.get("contacts") or [])[:1]:
                if c.get("email"):
                    contacts.append([f"{l.get('facility', '')}, {l.get('city', '')}: {c.get('name', '')}", c["email"]])
        people = [f"Promotore: {sp.get('leadSponsor', {}).get('name', '')}"]
        for o in (cl.get("overallOfficials") or [])[:2]:
            people.append(f"{o.get('name', '')}: responsabile, {o.get('affiliation', '')}")
        centres = [f"{l.get('facility', '')} ({l.get('city', '')}, {COUNTRY_IT.get(l.get('country', ''), l.get('country', ''))})" for l in (italian or locs)[:5]]
        text = f"{title} {summary} {' '.join(interventions)}"
        out.append({
            "id": f"nct-{nct}", "kind": "trial", "date": (st.get("lastUpdatePostDateStruct", {}) or {}).get("date", "")[:10],
            "cat": category(text), "ev": "t", "country": country, "countries": countries,
            "title_orig": title, "sum_orig": short_summary(summary, 380), "lang": "en",
            "url": f"https://clinicaltrials.gov/study/{nct}", "site": "ClinicalTrials.gov", "orig": f"Registro trial {nct}",
            "people": [x for x in people if x.split(": ", 1)[-1].strip(", ")], "refs": [["Scheda completa e criteri di inclusione", f"https://clinicaltrials.gov/study/{nct}"]],
            "contacts": contacts[:5], "centres": centres, "phase": ", ".join(phases),
            "status": "Recluta pazienti" if st.get("overallStatus") == "RECRUITING" else "Inizierà presto a reclutare",
            "tags": interventions[:6],
        })
    europe = {"Italia", "Svizzera", "Francia", "Germania", "Spagna", "Regno Unito", "Paesi Bassi", "Belgio", "Austria", "Svezia", "Danimarca", "Norvegia", "Finlandia", "Polonia", "Portogallo", "Grecia", "Irlanda", "Repubblica Ceca"}
    out.sort(key=lambda x: ("Italia" in x["countries"], bool(europe & set(x["countries"])), x["date"]), reverse=True)
    return out[:30]


def trusted(domain, src):
    d = (domain or "").lower().removeprefix("www.")
    return any(d == t or d.endswith("." + t) for t in src["trusted_news_domains"])


def gnews(topic, src):
    out = []
    params = {"it": ("it", "IT", "IT:it"), "en": ("en-US", "US", "US:en")}
    for lang, queries in topic.get("news_queries", {}).items():
        hl, gl, ceid = params[lang]
        for q in queries:
            url = "https://news.google.com/rss/search?" + urllib.parse.urlencode({"q": f"{q} when:30d", "hl": hl, "gl": gl, "ceid": ceid})
            try:
                root = ET.fromstring(get(url, accept="application/rss+xml"))
            except Exception as e:  # noqa: BLE001
                log("news", q, e)
                continue
            for it in root.iter("item"):
                s = it.find("source")
                surl = s.get("url", "") if s is not None else ""
                domain = urllib.parse.urlparse(surl).netloc
                if not trusted(domain, src):
                    continue
                title = clean(it.findtext("title", ""))
                sname = s.text if s is not None else domain
                if sname and title.endswith(" - " + sname):
                    title = title[: -len(sname) - 3]
                if not must_match(topic, title):
                    continue
                try:
                    date = email.utils.parsedate_to_datetime(it.findtext("pubDate", "")).date().isoformat()
                except Exception:  # noqa: BLE001
                    date = TODAY.isoformat()
                low = title.lower()
                ev = "a" if re.search(r"\bfda\b.*(clear|approv)|approv|autorizz|ema\b.*(raccomand|approv)", low) else (
                    "c" if re.search(r"\b(mice|mouse|rats?|topi|ratti|in laboratorio|lab-grown)\b", low) else "n")
                out.append({
                    "id": "news-" + re.sub(r"[^a-z0-9]+", "-", low)[:70].strip("-"), "kind": "notizia", "date": date,
                    "cat": category(title), "ev": ev, "country": "Italia" if lang == "it" else "", "countries": ["Italia"] if lang == "it" else [],
                    "title_orig": title, "sum_orig": "", "lang": lang, "url": it.findtext("link", ""), "site": sname or domain,
                    "orig": domain.removeprefix("www."), "people": [], "refs": [[f"Sito della fonte: {domain.removeprefix('www.')}", f"https://{domain}"]] if domain else [],
                    "contacts": [], "tags": [],
                })
    seen, uniq = set(), []
    for x in out:
        if x["id"] not in seen:
            seen.add(x["id"])
            uniq.append(x)
    return uniq


def youtube(topic, src):
    vids = []
    ns = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015", "m": "http://search.yahoo.com/mrss/"}
    for h in src.get("youtube_handles", []):
        try:
            page = get(f"https://www.youtube.com/@{h}", accept="text/html").decode("utf-8", "ignore")
            m = re.search(r'"(?:externalId|channelId)":"(UC[\w-]{22})"', page)
            if not m:
                log("youtube: nessun canale per", h)
                continue
            feed = ET.fromstring(get(f"https://www.youtube.com/feeds/videos.xml?channel_id={m.group(1)}", accept="application/atom+xml"))
        except Exception as e:  # noqa: BLE001
            log("youtube", h, e)
            continue
        author = feed.findtext("a:title", "", ns)
        for e in feed.findall("a:entry", ns):
            title = e.findtext("a:title", "", ns)
            desc = e.findtext("m:group/m:description", "", ns) or ""
            if not must_match(topic, title + " " + desc[:400]):
                continue
            vid = e.findtext("yt:videoId", "", ns)
            vids.append({"id": f"yt-{vid}", "title_orig": title, "by": author, "date": e.findtext("a:published", "", ns)[:10],
                         "kind": "Video", "about_orig": clean(desc)[:220], "url": f"https://www.youtube.com/watch?v={vid}",
                         "thumb": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"})
    return vids


# ---------------------------------------------------------------- engine (free, local)

_models = {}


def translator():
    if "mt" not in _models:
        from transformers import MarianMTModel, MarianTokenizer
        name = "Helsinki-NLP/opus-mt-tc-big-en-it"
        _models["mt"] = (MarianTokenizer.from_pretrained(name), MarianMTModel.from_pretrained(name, use_safetensors=True))
    return _models["mt"]


def translate(texts):
    if not texts:
        return []
    if not USE_MODELS:
        return texts
    tok, model = translator()
    out = []
    for i in range(0, len(texts), 8):
        batch = texts[i:i + 8]
        enc = tok(batch, return_tensors="pt", padding=True, truncation=True, max_length=400)
        gen = model.generate(**enc, max_new_tokens=400, num_beams=2)
        out += tok.batch_decode(gen, skip_special_tokens=True)
    return out


def translate_paras(texts):
    """Traduce testi di più paragrafi un paragrafo alla volta, per non perderne pezzi."""
    parts = [t.split("\n\n") for t in texts]
    flat = translate([p for ps in parts for p in ps])
    it, out = iter(flat), []
    for ps in parts:
        out.append("\n\n".join(next(it) for _ in ps))
    return out


def embedder():
    if "emb" not in _models:
        from sentence_transformers import SentenceTransformer
        _models["emb"] = SentenceTransformer("intfloat/multilingual-e5-small")
    return _models["emb"]


def embed(texts):
    return embedder().encode(texts, normalize_embeddings=True, batch_size=16)


def pack(v):
    import numpy as np
    q = np.clip(np.round(v * 127), -127, 127).astype("int8")
    return base64.b64encode(q.tobytes()).decode()


def unpack(s):
    import numpy as np
    v = np.frombuffer(base64.b64decode(s), dtype="int8").astype("float32") / 127
    return v / (np.linalg.norm(v) or 1)


def meaning(it, medical=True):
    k, ev = it.get("kind"), it.get("ev")
    if not medical:
        return "Notizia da una fonte autorevole. Apri il sito per leggere tutti i dettagli."
    if k == "trial":
        where = f" Centri in Italia: {len([c for c in it.get('centres', []) if 'Italia' in c])}." if "Italia" in it.get("countries", []) else ""
        return ("È uno studio clinico che sta cercando partecipanti. Leggi i criteri di inclusione nella scheda e parlane con il tuo medico: "
                "se sono adatti, si può contattare il centro." + where)
    if ev == "a":
        return "Riguarda un trattamento o dispositivo già approvato o in uso: chiedi al tuo medico se e dove è disponibile in Italia."
    if ev == "b":
        return "Risultati ottenuti su persone e pubblicati da una rivista scientifica. Non è ancora una cura disponibile: servono di solito altri studi."
    if ev == "r":
        return "Revisione che mette insieme i risultati di molti studi: utile per capire a che punto è la ricerca su questo tema."
    if ev == "c":
        return "Ricerca di laboratorio, su animali o tessuti. Può aprire strade nuove, ma di solito passano anni prima di arrivare ai pazienti."
    return "Notizia da una fonte giornalistica o istituzionale autorevole. Apri il sito per i dettagli e verifica sempre con il tuo medico."


def article_text(url):
    """Scarica la pagina dell'articolo e ne prende la descrizione e l'inizio del testo (per l'anteprima)."""
    from selectolax.lexbor import LexborHTMLParser as HTMLParser
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36", "Accept": "text/html"})
    with urllib.request.urlopen(req, timeout=25) as r:
        final = r.geturl()
        html = r.read(1_500_000).decode(r.headers.get_content_charset() or "utf-8", "replace")
    doc = HTMLParser(html)
    desc = ""
    for sel in ('meta[property="og:description"]', 'meta[name="description"]', 'meta[name="twitter:description"]'):
        n = doc.css_first(sel)
        if n and (n.attributes.get("content") or "").strip():
            desc = clean(n.attributes["content"])
            break
    for bad in doc.css("script,style,nav,header,footer,aside,form,figure,noscript"):
        bad.decompose()
    root = doc.css_first("article") or doc.css_first("main") or doc.body
    paras = [clean(p.text()) for p in (root.css("p") if root else [])]
    paras = [p for p in paras if len(p) > 80 and not re.search(r"cookie|subscribe|abbonati|newsletter|sign up|accedi", p, re.I)]
    text = desc
    for p in paras:
        if len(text) > 500:
            break
        if p[:60] not in text:
            text = (text + "\n\n" + p).strip()
    return final, text[:900]


def fill_news(items, limit=40):
    """Per le notizie da Google News: indirizzo vero dell'articolo e un'anteprima del testo."""
    todo = [i for i in items if i["kind"] == "notizia" and (not i.get("fetched") or "news.google.com" in i["url"]) and not i.get("curated")][:limit]
    if not todo:
        return
    try:
        from googlenewsdecoder import gnewsdecoder
    except Exception as e:  # noqa: BLE001
        log("decoder Google News non disponibile:", e)
        gnewsdecoder = None
    for i in todo:
        i["fetched"] = True
        url = i["url"]
        try:
            if "news.google.com" in url and gnewsdecoder:
                r = gnewsdecoder(url, interval=1)
                if r.get("success") and r.get("decoded_url"):
                    url = r["decoded_url"]
            if "news.google.com" in url:
                continue
            i["url"] = url  # anche se il sito non si lascia leggere, il link porta all'articolo vero
            final, text = article_text(url)
            i["url"] = final or url
            if text and len(text) > len(i.get("sum_orig") or ""):
                i["sum_orig"] = text
                # va ritradotto e ricalcolato con il testo nuovo
                for k in ("title", "sum", "e", "you"):
                    i.pop(k, None)
        except Exception as e:  # noqa: BLE001
            log("articolo non letto:", url[:90], repr(e)[:120])


def enrich(items, videos, medical=True):
    """Traduce in italiano, scrive 'cosa significa', calcola i vettori di significato e i collegamenti."""
    todo = [i for i in items if "title" not in i or i.get("untranslated")]
    en = [i for i in todo if i.get("lang") == "en"]
    try:
        titles = translate([i["title_orig"] for i in en])
        sums = translate_paras([i["sum_orig"] for i in en if i.get("sum_orig")])
        si = iter(sums)
        for i, t in zip(en, titles):
            i["title"] = t
            i["sum"] = next(si) if i.get("sum_orig") else ""
            i.pop("untranslated", None)
    except Exception as e:  # noqa: BLE001
        log("traduzione non riuscita, tengo i testi originali:", repr(e)[:300])
        for i in en:
            i["title"], i["sum"], i["untranslated"] = i["title_orig"], i.get("sum_orig", ""), True
    for i in todo:
        i.setdefault("title", i["title_orig"])
        i.setdefault("sum", i.get("sum_orig", ""))
        i.setdefault("you", meaning(i, medical))
    vt = [v for v in videos if "title" not in v or v.get("untranslated")]
    try:
        for v, t in zip(vt, translate([v["title_orig"] for v in vt])):
            v["title"], v["about"] = t, v.get("about_orig", "")
            v.pop("untranslated", None)
    except Exception as e:  # noqa: BLE001
        log("traduzione video non riuscita:", repr(e)[:200])
        for v in vt:
            v["title"], v["about"], v["untranslated"] = v["title_orig"], v.get("about_orig", ""), True
    if not USE_MODELS:
        return
    import numpy as np
    need = [i for i in items if "e" not in i]
    if need:
        vecs = embed(["passage: " + f"{i.get('title_orig') or i['title']}. {i.get('sum_orig') or i.get('sum', '')} {' '.join(i.get('tags', []))}" for i in need])
        for i, v in zip(need, vecs):
            i["e"] = pack(v)
    M = np.stack([unpack(i["e"]) for i in items]) if items else np.zeros((0, 384))
    S = M @ M.T
    for a, i in enumerate(items):
        order = np.argsort(-S[a])
        i["rel"] = [items[b]["id"] for b in order[1:6] if S[a, b] > 0.86][:3]


# ---------------------------------------------------------------- main

def topic_sources(t):
    """Quali fonti usare per l'argomento. Senza indicazioni: notizie e video sempre,
    articoli scientifici e trial solo se l'argomento ha i campi per cercarli."""
    s = t.get("sources", {})
    return {"notizie": s.get("notizie", True), "video": s.get("video", True),
            "studi": s.get("studi", bool(t.get("literature_query"))), "trial": s.get("trial", bool(t.get("trial_condition")))}


def main():
    topics = json.load(open(os.path.join(ROOT, "config", "topics.json")))
    src = json.load(open(os.path.join(ROOT, "config", "sources.json")))
    os.makedirs(DATA, exist_ok=True)
    index = []
    for t in topics:
        path = os.path.join(DATA, f"{t['id']}.json")
        old = json.load(open(path)) if os.path.exists(path) else {"items": [], "videos": []}
        items = {i["id"]: i for i in old.get("items", [])}
        videos = {v["id"]: v for v in old.get("videos", [])}
        lit_since = (TODAY - dt.timedelta(days=45 if items else 120)).isoformat()
        report = {}
        on = topic_sources(t)
        for name, fn in (("studi", lambda: europepmc(t, lit_since)), ("trial", lambda: ctgov(t)), ("notizie", lambda: gnews(t, src))):
            if not on[name]:
                continue
            try:
                found = fn()
            except Exception as e:  # noqa: BLE001
                log(name, "non riuscito:", e)
                found = []
            new = [f for f in found if f["id"] not in items]
            for f in found:
                if f["id"] in items and f["kind"] == "trial":
                    items[f["id"]].update({k: f[k] for k in ("date", "status", "contacts", "centres", "countries")})
            for f in new:
                items[f["id"]] = f
            report[name] = len(new)
        try:
            for v in (youtube(t, src) if on["video"] else []):
                videos.setdefault(v["id"], v)
        except Exception as e:  # noqa: BLE001
            log("video non riusciti:", e)
        cutoff = (TODAY - dt.timedelta(days=KEEP_DAYS)).isoformat()
        keep = [i for i in items.values() if i.get("curated") or (i.get("date") or "9999") >= cutoff]
        keep.sort(key=lambda i: (bool(i.get("curated")), i.get("date") or ""), reverse=True)
        trials = sorted([i for i in keep if i.get("kind") == "trial"], key=lambda x: ("Italia" in x.get("countries", []), x.get("date") or ""), reverse=True)
        drop = {i["id"] for i in trials[40:]}
        keep = sorted([i for i in keep[:MAX_ITEMS] if i["id"] not in drop], key=lambda i: i.get("date") or "", reverse=True)
        vids = sorted(videos.values(), key=lambda v: v.get("date") or "", reverse=True)[:60]
        try:
            fill_news(keep)
            enrich(keep, vids, t.get("medical", True))
        except Exception as e:  # noqa: BLE001
            log("motore non disponibile, salvo senza traduzione/vettori:", repr(e))
            for i in keep:
                if "title" not in i and i.get("lang") == "en":
                    i["untranslated"] = True
                i.setdefault("title", i.get("title_orig", ""))
                i.setdefault("sum", i.get("sum_orig", ""))
                i.setdefault("you", meaning(i, t.get("medical", True)))
            for v in vids:
                if "title" not in v:
                    v["untranslated"] = True
                v.setdefault("title", v.get("title_orig", ""))
                v.setdefault("about", v.get("about_orig", ""))
        # vettore del tema: permette all'app di dare la percentuale di pertinenza anche senza scaricare il motore
        tq = None
        try:
            import numpy as np
            qv = embed(["query: " + f"{t['name']}. {t.get('profile', '')} {', '.join(t.get('keywords', []))}"])[0]
            tq = pack(qv)
            sims = [float(np.dot(unpack(tq), unpack(i["e"]))) for i in keep if i.get("e")]
            if sims:
                log(t["id"], "somiglianza col tema p10/p50/p90/max:", *[round(float(x), 3) for x in np.percentile(sims, [10, 50, 90, 100])])
        except Exception as e:  # noqa: BLE001
            log("vettore del tema non calcolato:", repr(e))
        doc = {"topic": {**{k: t.get(k) for k in ("id", "name", "keywords", "profile", "trial_condition")}, "medical": t.get("medical", True), "sources": on, "qv": tq}, "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"),
               "items": keep, "videos": vids}
        json.dump(doc, open(path, "w"), ensure_ascii=False, separators=(",", ":"))
        index.append({"id": t["id"], "name": t["name"], "keywords": t["keywords"], "count": len(keep), "videos": len(vids),
                      "latest": keep[0]["date"] if keep else "", "updated": doc["updated"], "sources": on, "medical": t.get("medical", True)})
        log(t["id"], "nuovi:", report, "totale:", len(keep), "video:", len(vids))
    json.dump(index, open(os.path.join(DATA, "index.json"), "w"), ensure_ascii=False, indent=1)
    json.dump({"trusted_news_domains": src["trusted_news_domains"]}, open(os.path.join(DATA, "sources.json"), "w"), ensure_ascii=False)


if __name__ == "__main__":
    main()

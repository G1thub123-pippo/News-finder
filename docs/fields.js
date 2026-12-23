// Campi degli argomenti: ognuno ha testate autorevoli proprie, parole di contesto (per restringere la ricerca
// a quel settore), categorie e il tipo di studi da cercare. Tutto gira sul telefono, senza servizi a pagamento.

const F = (label, o) => ({ label, ...o });

export const FIELDS = {
  medicina: F("Medicina e salute", {
    yt: ["ReeveFoundation", "KesslerFoundation", "ShirleyRyanAbilityLab", "TheMiamiProject", "epflcampus", "MayoClinic", "ClevelandClinic"], studi: "pmc", trial: true,
    ctx: { it: ["salute", "medicina", "terapia", "pazienti", "malattia", "ospedale", "cura"], en: ["health", "medicine", "therapy", "patients", "disease", "treatment", "clinical"] },
    domains: ["iss.it", "aifa.gov.it", "salute.gov.it", "who.int", "nih.gov", "fda.gov", "ema.europa.eu", "nejm.org", "thelancet.com", "bmj.com", "nature.com", "sciencedaily.com", "medicalxpress.com", "statnews.com", "fondazioneveronesi.it", "airc.it", "humanitas.it", "policlinicogemelli.it"],
    cats: [], // usa le categorie mediche già presenti
  }),
  finanza: F("Finanza ed economia", {
    yt: ["CNBC", "FinancialTimes", "markets", "Reuters"], studi: "", ctx: { it: ["borsa", "mercati", "economia", "finanza", "investimenti", "banca", "tassi"], en: ["stocks", "markets", "economy", "finance", "investors", "bank", "rates"] },
    domains: ["ilsole24ore.com", "milanofinanza.it", "borsaitaliana.it", "bancaditalia.it", "consob.it", "ecb.europa.eu", "bloomberg.com", "ft.com", "wsj.com", "economist.com", "cnbc.com", "marketwatch.com", "reuters.com", "imf.org", "istat.it"],
    cats: [["fin-mercati", "Mercati e borsa", /borsa|azion|stock|shares|index|indice|nasdaq|ftse|mib|wall street/], ["fin-banche", "Banche e tassi", /banca|bank|tass|rate|bce|ecb|fed\b|mutu|mortgage/], ["fin-cripto", "Criptovalute", /bitcoin|crypto|cripto|blockchain|ethereum/], ["fin-macro", "Economia generale", /pil\b|gdp|inflazion|inflation|recession|lavoro|employment|jobs/]],
  }),
  politica: F("Politica", {
    yt: ["Reuters", "AssociatedPress", "BBCNews", "euronews"], studi: "", ctx: { it: ["governo", "parlamento", "politica", "elezioni", "ministro", "partito", "legge"], en: ["government", "parliament", "politics", "election", "minister", "party", "law"] },
    domains: ["governo.it", "camera.it", "senato.it", "quirinale.it", "europarl.europa.eu", "europa.eu", "ilpost.it", "politico.eu", "politico.com", "apnews.com", "reuters.com", "bbc.com", "bbc.co.uk", "ansa.it", "agi.it", "corriere.it", "repubblica.it", "lastampa.it", "ispionline.it"],
    cats: [["pol-ita", "Italia", /italia|governo|parlamento|camera|senato|meloni|regione|comune/], ["pol-eu", "Europa", /europ|bruxelles|brussels|commissione|commission/], ["pol-mondo", "Esteri", /usa|stati uniti|white house|cina|china|russia|ucraina|ukraine|onu|un\b|nato/], ["pol-leggi", "Leggi e decreti", /legge|decreto|riforma|law|bill|reform|referendum/]],
  }),
  sport: F("Sport", {
    yt: ["Formula1", "UEFA", "FIFA", "olympics", "SkySport"], studi: "", ctx: { it: ["sport", "partita", "campionato", "squadra", "gara", "atleta", "allenatore"], en: ["sport", "match", "league", "team", "race", "athlete", "coach"] },
    domains: ["gazzetta.it", "corrieredellosport.it", "tuttosport.com", "sportmediaset.mediaset.it", "skysports.com", "sport.sky.it", "espn.com", "bbc.co.uk", "theathletic.com", "uefa.com", "fifa.com", "olympics.com", "coni.it", "figc.it", "federtennis.it", "atptour.com"],
    cats: [["sp-calcio", "Calcio", /calcio|serie a|football|soccer|champions|gol\b|goal/], ["sp-tennis", "Tennis", /tennis|atp|wta|wimbledon|sinner/], ["sp-motori", "Motorsport", /formula 1|\bf1\b|motogp|rally|gran premio|grand prix/], ["sp-altro", "Altri sport", /basket|nba|ciclismo|cycling|volley|nuoto|swimming|atletica|athletics|sci\b|ski/]],
  }),
  motori: F("Motori", {
    yt: ["Formula1", "TopGear", "Motor1com", "InsideEVs", "quattroruote"], studi: "", ctx: { it: ["auto", "automobile", "moto", "motore", "veicolo", "guida", "modello"], en: ["car", "cars", "vehicle", "motorcycle", "engine", "automotive", "model"] },
    domains: ["quattroruote.it", "alvolante.it", "motor1.com", "omniauto.it", "insideevs.it", "insideevs.com", "autocar.co.uk", "caranddriver.com", "motortrend.com", "topgear.com", "motorsport.com", "formula1.com", "dueruote.it", "motociclismo.it", "autonews.com", "electrek.co"],
    cats: [["mo-elettr", "Auto elettriche", /elettric|electric|\bev\b|batteri|battery|ricaric|charging|ibrid|hybrid/], ["mo-nuovi", "Nuovi modelli", /nuov[ao]|new model|lancio|launch|debutto|unveil|prova|review|test drive/], ["mo-moto", "Moto", /moto\b|motorcycle|scooter|motogp/], ["mo-corse", "Corse", /formula 1|\bf1\b|rally|gran premio|grand prix|le mans/]],
  }),
  robotica: F("Robotica", {
    yt: ["BostonDynamics", "IEEESpectrum", "TwoMinutePapers"], studi: "arxiv", arxivCat: "cs.RO", ctx: { it: ["robot", "robotica", "automazione", "drone", "umanoide"], en: ["robot", "robotics", "automation", "drone", "humanoid"] },
    domains: ["spectrum.ieee.org", "ieee.org", "therobotreport.com", "robohub.org", "techcrunch.com", "wired.com", "wired.it", "technologyreview.com", "iit.it", "santannapisa.it", "mit.edu", "news.mit.edu", "ethz.ch", "bostondynamics.com", "nature.com", "science.org"],
    cats: [["ro-uman", "Umanoidi", /umanoid|humanoid|bipede|biped/], ["ro-ind", "Industria", /industr|fabbric|factory|warehouse|magazzin|cobot|manufactur/], ["ro-med", "Medicina", /chirurg|surg|riabilit|rehab|esoschel|exoskelet|protes|prosthe/], ["ro-drone", "Droni e veicoli", /drone|autonom|self-driving|guida autonoma/]],
  }),
  ai: F("Intelligenza artificiale", {
    yt: ["GoogleDeepMind", "OpenAI", "anthropic-ai", "TwoMinutePapers"], studi: "arxiv", arxivCat: "cs.AI", ctx: { it: ["intelligenza artificiale", "IA", "modello", "algoritmo", "apprendimento automatico", "chatbot"], en: ["artificial intelligence", "AI", "machine learning", "model", "algorithm", "neural network", "LLM"] },
    domains: ["technologyreview.com", "wired.com", "wired.it", "theverge.com", "arstechnica.com", "techcrunch.com", "venturebeat.com", "deepmind.google", "openai.com", "anthropic.com", "huggingface.co", "nature.com", "science.org", "ilpost.it", "agendadigitale.eu", "ai4business.it"],
    cats: [["ai-mod", "Nuovi modelli", /model|modell|llm|gpt|gemini|claude|llama|release|rilasci/], ["ai-reg", "Regole ed etica", /ai act|regol|regulat|leg|law|etic|ethic|privacy|copyright/], ["ai-lav", "Lavoro e aziende", /lavor|job|aziend|compan|startup|invest|funding/], ["ai-ric", "Ricerca", /ricerc|research|paper|benchmark|studio|study/]],
  }),
  cucina: F("Cucina", {
    yt: ["GialloZafferano", "bonappetit", "SeriousEats", "gamberorosso"], studi: "", ctx: { it: ["cucina", "ricetta", "ristorante", "chef", "cibo", "piatto", "ingredienti"], en: ["cooking", "recipe", "restaurant", "chef", "food", "dish", "ingredients"] },
    domains: ["gamberorosso.it", "lacucinaitaliana.it", "giallozafferano.it", "cucchiaio.it", "agrodolce.it", "dissapore.com", "identitagolose.it", "guide.michelin.com", "seriouseats.com", "bonappetit.com", "epicurious.com", "bbcgoodfood.com", "nytimes.com", "eater.com", "slowfood.it"],
    cats: [["cu-ric", "Ricette", /ricett|recipe|come preparare|how to make/], ["cu-rist", "Ristoranti e chef", /ristorant|restaurant|chef|stell|michelin|trattori/], ["cu-vino", "Vino e bevande", /vino|wine|birra|beer|cocktail|caff[eè]|coffee/], ["cu-salute", "Alimentazione", /dieta|diet|nutriz|nutrition|salut|health/]],
  }),
  animali: F("Animali domestici", {
    yt: ["ASPCA", "NatGeoWILD", "AmericanKennelClub"], studi: "pmc", ctx: { it: ["cane", "gatto", "animali domestici", "veterinario", "cucciolo", "animale"], en: ["dog", "cat", "pets", "veterinary", "puppy", "animal"] },
    domains: ["fnovi.it", "anmvi.it", "enpa.it", "lav.it", "izsvenezie.it", "salute.gov.it", "akc.org", "aspca.org", "rspca.org.uk", "avma.org", "vet.cornell.edu", "petmd.com", "thekennelclub.org.uk", "nationalgeographic.com", "nationalgeographic.it"],
    cats: [["an-salute", "Salute e veterinario", /veterin|malatt|disease|salut|health|vaccin|parass|parasit/], ["an-cibo", "Alimentazione", /cibo|food|aliment|diet|croccant/], ["an-comp", "Comportamento", /comportament|behavio|addestr|training|educaz/], ["an-legge", "Leggi e adozioni", /legge|law|adozion|adopt|abbandon|canil|shelter/]],
  }),
  famiglia: F("Famiglia", {
    yt: ["UNICEF", "SaveTheChildren"], studi: "", ctx: { it: ["famiglia", "figli", "genitori", "bambini", "infanzia", "adolescenti"], en: ["family", "children", "parents", "kids", "childhood", "teenagers"] },
    domains: ["unicef.it", "unicef.org", "savethechildren.it", "istat.it", "inps.it", "uppa.it", "nostrofiglio.it", "healthychildren.org", "aap.org", "who.int", "ilpost.it", "famigliacristiana.it", "governo.it", "bbc.com", "theguardian.com"],
    cats: [["fa-bonus", "Aiuti e bonus", /bonus|assegn|inps|aiut|contribut|allowance|benefit/], ["fa-salute", "Salute dei figli", /pediatr|salut|health|vaccin|sonno|sleep/], ["fa-scuola", "Scuola ed educazione", /scuol|school|educaz|educat|compiti|homework/], ["fa-ado", "Adolescenti", /adolesc|teen|ragazz|social|smartphone/]],
  }),
  commercio: F("Commercio", {
    yt: ["CNBC", "Reuters", "FinancialTimes"], studi: "", ctx: { it: ["commercio", "negozi", "vendite", "consumatori", "prezzi", "e-commerce", "imprese"], en: ["retail", "stores", "sales", "consumers", "prices", "e-commerce", "business"] },
    domains: ["ilsole24ore.com", "mimit.gov.it", "agcm.it", "istat.it", "confcommercio.it", "unioncamere.it", "ice.it", "reuters.com", "bloomberg.com", "ft.com", "retaildive.com", "modernretail.co", "businessinsider.com", "forbes.com", "repubblica.it"],
    cats: [["co-ecom", "E-commerce", /e-commerce|ecommerce|online|amazon|shopify|marketplace/], ["co-prezzi", "Prezzi e consumi", /prezz|price|inflaz|inflation|consum|saldi|sales/], ["co-export", "Export e dazi", /export|import|dazi|tariff|dogan|custom/], ["co-regole", "Regole e fisco", /legge|law|fisc|tax|iva|vat|regol|regulat/]],
  }),
  tempolibero: F("Tempo libero", {
    yt: ["lonelyplanet", "NatGeo"], studi: "", ctx: { it: ["viaggi", "eventi", "mostre", "concerti", "turismo", "vacanze", "tempo libero"], en: ["travel", "events", "exhibitions", "concerts", "tourism", "holidays", "leisure"] },
    domains: ["touringclub.it", "lonelyplanet.com", "lonelyplanetitalia.it", "nationalgeographic.com", "nationalgeographic.it", "cntraveler.com", "cntraveller.it", "italia.it", "enit.it", "timeout.com", "ilpost.it", "corriere.it", "repubblica.it", "theguardian.com", "beniculturali.it"],
    cats: [["tl-viaggi", "Viaggi", /viagg|travel|vacanz|holiday|volo|flight|hotel|meta\b|destination/], ["tl-eventi", "Eventi e concerti", /concert|festival|evento|event|spettacol|show|teatro|theatre/], ["tl-mostre", "Mostre e musei", /mostr|exhibit|muse/], ["tl-natura", "Natura e outdoor", /montagn|mountain|mare|sea|trekking|parco|park|outdoor|bici|bike/]],
  }),
  libri: F("Libri", {
    yt: ["PenguinBooks", "TheGuardian"], studi: "", ctx: { it: ["libro", "libri", "romanzo", "scrittore", "autore", "editore", "lettura"], en: ["book", "books", "novel", "writer", "author", "publisher", "reading"] },
    domains: ["illibraio.it", "ilpost.it", "lettura.corriere.it", "corriere.it", "repubblica.it", "lastampa.it", "aie.it", "salonelibro.it", "premiostrega.it", "nytimes.com", "theguardian.com", "publishersweekly.com", "thebookseller.com", "lrb.co.uk", "newyorker.com"],
    cats: [["li-nuovi", "Nuove uscite", /uscit|nuovo libro|new book|in libreria|release|out now|debutto/], ["li-premi", "Premi", /premio|prize|award|strega|campiello|booker|nobel|pulitzer/], ["li-autori", "Autori e interviste", /intervist|interview|scrittric|scrittore|writer|author/], ["li-edit", "Editoria", /editor|publish|librer|bookshop|vendite|sales/]],
  }),
  scuola: F("Scuola", {
    yt: ["TEDEd", "khanacademy", "OECD"], studi: "", ctx: { it: ["scuola", "studenti", "insegnanti", "docenti", "istruzione", "università", "esami"], en: ["school", "students", "teachers", "education", "university", "exams"] },
    domains: ["mim.gov.it", "miur.gov.it", "mur.gov.it", "indire.it", "invalsi.it", "orizzontescuola.it", "tecnicadellascuola.it", "skuola.net", "scuolainforma.it", "oecd.org", "unesco.org", "ilpost.it", "corriere.it", "repubblica.it", "timeshighereducation.com"],
    cats: [["sc-norme", "Norme e concorsi", /concors|decreto|norma|circolar|graduator|ministero/], ["sc-esami", "Esami e maturità", /esam|maturit|prova|test|invalsi/], ["sc-uni", "Università", /universit|ateneo|laurea|degree|college/], ["sc-did", "Didattica", /didattic|teaching|metod|digital|tecnolog|inclusion/]],
  }),
  tecnologia: F("Tecnologia", {
    yt: ["TheVerge", "mkbhd", "WIRED", "hdblog"], studi: "arxiv", arxivCat: "cs", ctx: { it: ["tecnologia", "smartphone", "computer", "software", "digitale", "dispositivo"], en: ["technology", "smartphone", "computer", "software", "digital", "device"] },
    domains: ["wired.it", "wired.com", "hdblog.it", "dday.it", "punto-informatico.it", "tomshw.it", "theverge.com", "arstechnica.com", "techcrunch.com", "engadget.com", "cnet.com", "technologyreview.com", "zdnet.com", "macitynet.it", "agendadigitale.eu"],
    cats: [["te-smart", "Smartphone e dispositivi", /smartphone|iphone|android|tablet|wearable|dispositiv|device/], ["te-sw", "Software e app", /software|app\b|aggiornament|update|sistema operativo|windows|macos|ios/], ["te-sic", "Sicurezza", /sicurezz|security|hacker|attacco|attack|malware|privacy|truffa|scam/], ["te-rete", "Internet e reti", /internet|5g|fibra|fiber|wifi|satellit|starlink|rete/]],
  }),
};

export const FIELD_KEYS = Object.keys(FIELDS);
export const fieldOf = (meta) => FIELDS[meta?.field] ? meta.field : meta?.medical === false ? "" : "medicina";
export const ALL_CATS = FIELD_KEYS.flatMap((k) => FIELDS[k].cats.map(([c, l]) => [c, l]));
export function catFor(field, text) {
  const f = FIELDS[field];
  if (!f || !f.cats.length) return null;
  return (f.cats.find(([, , r]) => r.test(text)) || [null])[0] || "altro";
}

# News finder

App gratuita che ogni mattina cerca in tutto il mondo novità verificate su un argomento (per esempio la lesione spinale) e le presenta in italiano, in modo comprensibile.

## Come funziona

- **Ricerca quotidiana** (`scanner/scan.py`, eseguita ogni mattina da GitHub Actions, gratis):
  - articoli scientifici con revisione da Europe PMC (include PubMed);
  - trial clinici che reclutano da ClinicalTrials.gov, con centri e contatti pubblicati;
  - notizie da Google News, tenute solo se arrivano dai domini in `config/sources.json`;
  - video recenti dei canali YouTube ufficiali elencati in `config/sources.json`.
- **Motore che capisce il contesto, gratuito**:
  - durante la ricerca, un traduttore libero (Helsinki-NLP opus-mt-en-it) porta titoli e sintesi in italiano e un modello multilingue (intfloat/multilingual-e5-small) calcola il "significato" di ogni notizia e i collegamenti tra notizie;
  - nell'app, lo stesso modello gira sul telefono (Transformers.js): legge la descrizione scritta dall'utente, la confronta con le notizie, le ordina per pertinenza e spiega perché ognuna è vicina a quello che ha scritto. La descrizione non lascia mai il telefono.
- **App** (`docs/`): sito statico, funziona su telefono e computer e si può aggiungere alla schermata Home. Letture, archivio, parole chiave e descrizioni restano sul dispositivo di ogni persona.

## Aggiungere un argomento alla ricerca automatica

Aggiungi un blocco in `config/topics.json` con nome, parole chiave, la query per gli articoli scientifici, la condizione per i trial e le parole per filtrare notizie e video. Dalla scheda Actions puoi lanciare subito "Ricerca quotidiana" con "Run workflow".

## Avvertenza

Le notizie non sostituiscono il parere medico. Traduzioni e livelli di evidenza sono automatici: in caso di dubbio fa fede la fonte originale.

# Organizzazione dello spazio di lavoro

Chi gestisce più progetti deve prima sapere che cosa richiede attenzione. Le scadenze si leggono insieme a priorità, titolo e progetto di appartenenza. Repository, persone e percorsi servono quando si entra nel contesto di un progetto o si cerca dove intervenire.

| Vista | Domanda a cui risponde | Cosa contiene |
| --- | --- | --- |
| Spazio di lavoro | Cosa devo fare adesso? | Agenda per scadenza, filtro per priorità, completamento e modifica dei task, creazione rapida, progetti da riprendere. |
| Progetti | Come ritrovo il progetto giusto? | Catalogo ricercabile anche per task, repository e percorsi, stato, quantità di lavoro aperto e preferiti. |
| Dettaglio progetto | Cosa mi serve per lavorarci? | Task, repository, Git, percorsi, link, collaboratori, permessi e documentazione. |
| Mappa | Quali progetti si trovano su questa macchina? | Grafo con nodi trascinabili e collegamenti derivati dai percorsi, zoom, filtro per macchina ed elenco accessibile dei percorsi. |
| Account | Come gestisco il mio accesso? | Profilo, password, tema e sessione. |

La home limita il primo elenco di attività, poi permette di estenderlo. Il grafico confronta gruppi di scadenze e ogni barra apre il gruppo corrispondente. Le preferenze locali comprendono progetti fissati, densità del catalogo, visibilità del grafico e tema. Il rosso indica ritardi o priorità alta, l'ambra evidenzia le scadenze del giorno e l'indaco orienta navigazione e azioni. I percorsi documentano associazioni registrate. Il prodotto non raccoglie ancora telemetria sullo stato delle macchine, cronologia di deploy o responsabilità individuali sui task.

## Documentazione di progetto

Ogni progetto può avere più documenti markdown (specifica, architettura, note) modificabili da owner ed editor con l'editor WYSIWYG/codice. Il salvataggio è automatico e ogni modifica crea una revisione numerata con hash del contenuto: la cronologia è implicita come in Google Docs. Le versioni possono ricevere tag nominati (release, bozza) e qualsiasi revisione può essere ripristinata come nuova versione senza cancellare la storia. I visualizzatori leggono i documenti in sola lettura.

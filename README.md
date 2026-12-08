# Frecce 3D

Puzzle 3D per iPhone (web app installabile): un solido ricoperto di frecce.
I solidi cambiano a ogni livello: cubo, lastra, L, scala, T, U, ziggurat,
croce, cubo intagliato, anello (con tunnel), H, croce 3D.
Ruota il solido con le dita e tocca le frecce per liberarle.

## Regole
- Ogni freccia scorre solo nel verso in cui punta.
- La freccia scorre sulla superficie, sale anche sulle pareti interne, e vola via
  dal primo spigolo sporgente, se la strada è libera.
- Se incontra un'altra freccia si scontra e perdi una vita (3 vite per livello).
- Le frecce possono piegarsi e girare attorno agli spigoli del solido.
- Ogni livello è generato in modo da avere sempre almeno una soluzione.
- La difficoltà cresce a ogni livello: le frecce si bloccano a catena e all'inizio
  ne sono libere sempre meno.
- 3 suggerimenti per livello (la lampadina evidenzia una freccia libera e ruota il solido per mostrarla).

## Comandi
- Trascina: ruota il solido (con inerzia)
- Due dita: pizzica per ingrandire verso il punto toccato, trascina per spostare la vista (rotella su computer)
- Tocca: libera una freccia
- Pulsante cubo: riallinea la vista. Pulsante freccia circolare: ricomincia il livello.

## Installare sull'iPhone
1. Pubblica la cartella su un hosting statico HTTPS (es. GitHub Pages: Settings → Pages → branch).
2. Apri l'indirizzo con Safari → Condividi → **Aggiungi alla schermata Home**.
3. Si apre a schermo intero e, dopo la prima apertura, funziona anche offline (in aereo o senza segnale).

La partita in corso viene salvata a ogni mossa: chiudendo o sospendendo l'app si riprende dallo stesso punto, con le stesse frecce, vite e suggerimenti.

## Varianti

Si attivano con gli interruttori nella schermata iniziale; tutti spenti = gioco classico.

- **Esperto**: solidi più grandi (anche Castello e Cubo forato, con ponti e gallerie), da 400 a 800 frecce.
- **Lucchetti** (interruttore, dal livello 3): una freccia col lucchetto si apre solo dopo aver liberato il numero di frecce indicato. Toccarla prima non costa vite. I livelli restano sempre risolvibili.
- **Perfetto**: una sola vita.
- **Nebbia**: si vedono solo le frecce vicine al centro dello schermo.
- **Sfida del giorno**: un livello Difficile avanzato diverso ogni giorno, con cronometro, miglior tempo e serie di giorni consecutivi.

Prova in locale: `python3 -m http.server` e apri `http://localhost:8000`.

## Struttura
- `index.html`, `css/style.css`: interfaccia
- `js/logic.js`: griglia sulla superficie del solido, generatore dei livelli, regole
- `js/main.js`: rendering 3D (three.js), input touch, animazioni, suoni, salvataggio
- `vendor/three.module.min.js`: three.js r160 (MIT)
- `sw.js`, `manifest.webmanifest`, `icons/`: web app installabile e offline
- `tools/build-single.py`: crea una versione in un unico file HTML

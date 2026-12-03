# Plan: Schul-App mit Aufnahme und Handschrift-Mitschrift

Für alle, die hier weiterarbeiten (auch Claude auf dem iPad). Der Nutzer ist Programmieranfänger und schreibt Deutsch.

## Ziel

Die bestehende Schul-App (Kalender, Mitschrift, Ordner) bekommt einen Bereich **Diktat** (in der Seitenleiste). Daraus soll werden:

Aufnehmen -> Text (Whisper) -> auf eine Seite zusammenfassen -> als Handschrift auf das A4-Mitschrift-Blatt schreiben -> im Ordner speichern

Die App läuft am Ende **ohne PC auf dem iPad Air 13"** (Web-App in Safari, über GitHub Pages, nach dem ersten Laden offline).

## Entscheidungen

- **Spracherkennung:** Whisper, läuft im Browser auf dem iPad (transformers.js, WebGPU). Kein Konto, kein Schlüssel, keine Kosten. Das Modell wird einmal geladen (ca. 40 bis 250 MB). Welches Modell auf dem iPad läuft (base oder small), muss dort gemessen werden.
- **Zusammenfassen:** (1) von Hand: Text kopieren, in die Claude-App einfügen, Ergebnis zurückkopieren; (2) kleines Modell im Browser, nur wenn die Qualität reicht; (3) Claude-Schnittstelle nur nach ausdrücklicher Entscheidung des Nutzers (kostet Geld).
- **Handschrift:** schreibt auf das vorhandene Mitschrift-Blatt (`js/mitschrift.js`). Freie Handschrift-Schrift Caveat als Datei im Repo (`fonts/Caveat.ttf`, fette Variante `fonts/Caveat-Bold.ttf` mit fontTools aus derselben Datei erzeugt). Entschieden: weißes Papier ohne Linien, Text schwarz, Überschriften fett und orange, Stil locker (Werte in `LOOSE` in `js/handschrift.js`).
- **Aufnahme:** bis "Stopp", höchstens 45 Minuten. Schon während der Aufnahme wird in Abschnitten (20–28 s, an Sprechpausen geschnitten) erkannt. Jeder Abschnitt wird sofort in IndexedDB gesichert (`tonstuecke`) und erst gelöscht, wenn sein Text da ist. Live zusammenfassen kommt später.
- **Geld:** nie etwas Kostenpflichtiges einbauen oder abschließen.

## Stand

Erledigt und am PC (Chromium) getestet, **noch nicht auf dem iPad**:

- Handschrift-Renderer `js/handschrift.js` (Schrift Caveat + opentype.js, Markdown-Überschriften und Stichpunkte, mehrere Seiten).
- Diktat `js/diktat.js`: Aufnahme (AudioWorklet `js/aufnahme-worklet.js`), Whisper im Worker `js/whisper-worker.js`, Text für Claude kopieren, Zusammenfassung einfügen, auf Mitschrift-Blätter schreiben.
- Service Worker `sw.js`: App offline nutzbar (Server aus, Internet aus: getestet), setzt COOP/COEP → mehrere Rechenkerne.
- Gemessen am PC (4 Kerne, ohne Grafikchip, 30 s Ton): Schnell 7,4 s → 4,3 s, Genau 20,5 s → 10,8 s mit mehreren Kernen.

## Nächste Schritte

1. **Hosting (Entscheidung des Nutzers):** Das Repo ist privat, GitHub Pages ist dafür kostenpflichtig. Möglich: Repo öffentlich + GitHub Pages, oder Netlify/Cloudflare Pages (gratis, Repo bleibt privat).
2. Auf dem iPad messen: läuft WebGPU? Genau oder Schnell? Arbeitsspeicher, 45 Minuten am Stück.
3. Als Nächstes (Wunsch des Nutzers): Farbe der Überschriften (und evtl. der Schrift) selbst auswählen. `Handschrift.write(text, { color, headingColor })` nimmt die Farben schon entgegen.
4. Später: live während der Stunde zusammenfassen.

## Hinweise für das iPad

- Mikrofon nur über HTTPS (GitHub Pages liefert das).
- Tab im Vordergrund und Bildschirm an lassen; nicht als Homescreen-App öffnen.
- Safari beendet Tabs mit zu viel Arbeitsspeicher: Modelle erst messen.
- Die Aufnahme nutzt rohe Mikrofon-Werte (AudioWorklet), kein `MediaRecorder` – das Dateiformat von Safari spielt keine Rolle.
- Mehrere Rechenkerne brauchen Cross-Origin-Isolation: `sw.js` setzt die Kopfzeilen, beim ersten Besuch lädt die Seite einmal neu. Auf dem iPad prüfen (`crossOriginIsolated` muss `true` sein).
- Neue App-Dateien in `sw.js` (APP_FILES) eintragen, sonst fehlen sie offline.

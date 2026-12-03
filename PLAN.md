# Plan: Schul-App mit Aufnahme und Handschrift-Mitschrift

Für alle, die hier weiterarbeiten (auch Claude auf dem iPad). Der Nutzer ist Programmieranfänger und schreibt Deutsch.

## Ziel

Die bestehende Schul-App (Kalender, Mitschrift, Ordner) bekommt unten einen Knopf **Aufnehmen**. Daraus soll werden:

Aufnehmen -> Text (Whisper) -> auf eine Seite zusammenfassen -> als Handschrift auf das A4-Mitschrift-Blatt schreiben -> im Ordner speichern

Die App läuft am Ende **ohne PC auf dem iPad Air 13"** (Web-App in Safari, über GitHub Pages, nach dem ersten Laden offline).

## Entscheidungen

- **Spracherkennung:** Whisper, läuft im Browser auf dem iPad (transformers.js, WebGPU). Kein Konto, kein Schlüssel, keine Kosten. Das Modell wird einmal geladen (ca. 40 bis 250 MB). Welches Modell auf dem iPad läuft (base oder small), muss dort gemessen werden.
- **Zusammenfassen:** (1) von Hand: Text kopieren, in die Claude-App einfügen, Ergebnis zurückkopieren; (2) kleines Modell im Browser, nur wenn die Qualität reicht; (3) Claude-Schnittstelle nur nach ausdrücklicher Entscheidung des Nutzers (kostet Geld).
- **Handschrift:** schreibt auf das vorhandene Mitschrift-Blatt (`js/mitschrift.js`). Freie Handschrift-Schrift als Datei im Repo, leichte Unregelmäßigkeiten. Offen: Papier (liniert/kariert/blanko), Stiftfarbe, Stil (ordentlich/hingekritzelt).
- **Aufnahme:** nach der Stunde verarbeiten (iPad am Ladegerät), live später. Aufnahme in Stücken à 60 s sichern, damit nichts verloren geht.
- **Geld:** nie etwas Kostenpflichtiges einbauen oder abschließen.

## Nächste Schritte

1. Handschrift-Renderer: Text auf das Mitschrift-Blatt schreiben (am PC prüfbar).
2. Aufnahme-Knopf und Whisper im Browser (auf dem iPad messen).
3. Zusammenfassen (zuerst von Hand mit Claude).

## Hinweise für das iPad

- Mikrofon nur über HTTPS (GitHub Pages liefert das).
- Tab im Vordergrund und Bildschirm an lassen; nicht als Homescreen-App öffnen.
- Safari beendet Tabs mit zu viel Arbeitsspeicher: Modelle erst messen.
- Safari nimmt als `audio/mp4` auf, Chrome als `audio/webm`.
- Mehrere Rechenkerne brauchen Cross-Origin-Isolation (Service Worker setzt die Kopfzeilen); auf dem iPad zu prüfen.

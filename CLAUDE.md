# Schul-App

Baue eine Schul-App als Grundstein, die ich später Schritt für Schritt erweitern möchte.

## Ziel
Die App ist ein Wochenkalender für Schulsachen: Tests (inkl. Teststoff) und Hausaufgaben eintragen, damit ich nichts vergesse oder durcheinanderbringe. Zeiten sind irrelevant, nur der Tag zählt. Mehr soll die erste Version nicht können.

## Technik
- Einfache Web-App mit HTML, CSS und JavaScript, ohne schwere Frameworks. Ich bin Anfänger, der Code soll gut lesbar und kommentiert sein.
- Daten bleiben gespeichert (z. B. localStorage), auch nach dem Neuladen.
- Der Code ist modular aufgebaut (Kalender als eigenes Modul), damit später weitere Bereiche und Funktionen leicht dazukommen.
- Einträge speichern ein echtes Datum, nicht nur den Wochentag.
- Die App muss auf Desktop UND Handy gut funktionieren (responsive, Touch-Unterstützung).

## Layout
- Zweigeteilter Bildschirm.
- Links: Seitenleiste, am Desktop maximal ca. ein Sechstel der Breite, dunkelgrau. Sie funktioniert wie ein Datei-Explorer mit Überordnern. Aktuell gibt es nur einen Eintrag: "Kalender". Später kommen weitere dazu.
- Die Seitenleiste lässt sich per Klick/Tipp ein- und ausklappen. Am Handy ist sie standardmäßig eingeklappt und wird nur bei Bedarf ausgeklappt.
- Rechts: der Hauptbereich mit dem Kalender, ein etwas helleres Grau als links, aber insgesamt trotzdem dunkel.

## Kalender
- Wochenansicht von Montag bis Freitag, die Tage laufen von links nach rechts.
- Oben stehen die Kürzel Mo, Di, Mi, Do, Fr.
- Gestaltung wie der iPhone-Kalender: dezente Trennlinien, aber keine Uhrzeiten.
- Die Spalte des heutigen Tages ist etwas heller als die anderen, damit man sie auf einen Blick erkennt (nur die aktuelle Woche zeigt das).
- Oben rechts steht ein Plus-Button zum Hinzufügen.

## Wochen wechseln
- Wischen: Mit gedrückter Maustaste (Desktop) bzw. per Wischgeste (Handy) auf einer leeren Kalenderfläche nach links oder rechts ziehen, um die Woche zu wechseln. Das soll sich flüssig anfühlen, mit sanfter Slide-Animation.
- Pfeile oben links und oben rechts, auf beiden Seiten je zwei:
  - Innerer Pfeil (normal): genau eine Woche zurück bzw. vor.
  - Äußerer Pfeil (weiter außen, z. B. doppelter Pfeil): genau 4 Wochen zurück bzw. vor. Es wird also die gleiche Woche angezeigt, nur 4 Wochen früher oder später (kein Kalendermonat, immer exakt 28 Tage).
- Links oben sind die Pfeile für "zurück", rechts oben die für "vor". Das Plus bleibt oben rechts gut erreichbar und darf nicht mit den Pfeilen kollidieren.
- Das Wischen zum Wochenwechsel darf nicht mit dem Verschieben von Einträgen in Konflikt geraten: Wischt man auf einem Eintrag, wird dieser verschoben. Wischt man auf leerer Fläche, wechselt die Woche. Am Handy wird ein Eintrag erst nach kurzem Gedrückthalten (Long-Press) verschiebbar.

## Einträge hinzufügen
- Ein Klick auf "+" öffnet ein abgerundetes Fenster in der Mitte des rechten Bereichs (ungefähr über Mittwoch).
- Reihenfolge im Fenster:
  1. Typ wählen: Test, Hausaufgabe oder Sonstiges
  2. Name (z. B. "Geschichte Test", "Italienisch Hausaufgabe")
  3. Beschreibung (z. B. Seitenzahl oder Teststoff)
- Der Eintrag erscheint als abgerundetes Rechteck im Kalender.
- Farben nach Typ: Test = Rot, Hausaufgabe = Orange, Sonstiges = Gelb. Alle Farben sind gedämpft, also keine Neonfarben.
- Auf dem Rechteck steht nur der Name. Die Beschreibung sieht man erst, wenn man auf den Eintrag klickt.

## Eintrag ansehen und löschen
- Ein Klick auf einen Eintrag öffnet ein abgerundetes Fenster mit Typ, Name und Beschreibung (änderbar).
- Oben rechts in diesem Fenster ist ein Mülleimer-Symbol.
- Klick auf den Mülleimer fragt: "Wirklich löschen?" mit den Optionen Ja und Nein. Erst bei "Ja" wird der Eintrag gelöscht.

## Drag & Drop (sehr wichtig)
- Einträge lassen sich per Ziehen auf andere Tage verschieben (Maus und Touch).
- Das Ziehen muss sich sehr flüssig und smooth anfühlen. Der Eintrag folgt dem Finger/der Maus ohne Ruckeln.
- Beim Loslassen rastet der Eintrag automatisch auf dem nächstgelegenen Tag ein, mit einer kurzen, sanften Animation. Während des Ziehens passiert kein Einrasten.
- Die Höhe innerhalb des Tages ist frei wählbar, aber die Zuordnung zum Tag muss immer eindeutig sein.

## Design
- Entspannt, aufgeräumt, ruhig und luftig mit viel Platz.
- Keine grellen oder zu hellen Farben, kein Neon.
- Abgerundete Ecken, weiche Übergänge, dezente Schatten.

## Nicht erwünscht
- Zu viele Funktionen, die ich nicht verlangt habe.
- Uhrzeiten, Wochenende, überladene Menüs.
- Eine unordentliche, unübersichtliche Oberfläche.

## Vorgehen
Erkläre kurz deinen Plan, bevor du baust. Baue zuerst nur diese Grundfunktionen und sorge dafür, dass sie sauber laufen.

## Neues Ziel

Aufnahme, Whisper, Zusammenfassung und Handschrift-Mitschrift kommen dazu. **Lies `PLAN.md`.** Für die neuen Teile sind Bibliotheken per CDN und GitHub Pages erlaubt. Kein Geld ausgeben, nie behaupten, dass etwas funktioniert, ohne es geprüft zu haben.

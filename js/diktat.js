/* =========================================================
   Diktat-Modul
   ---------------------------------------------------------
   1. Aufnehmen: Mikrofon → Text (Whisper, läuft im Browser)
   2. Text für Claude kopieren (mit kurzer Anleitung)
   3. Zusammenfassung einfügen → als Handschrift auf Mitschrift-Blätter
     A. Einstellungen & Speicher
     B. Spracherkennung (Whisper-Worker)
     C. Aufnahme (Mikrofon, Abschnitte, 45-Minuten-Grenze)
     D. Kopieren, Einfügen, Aufschreiben
     E. Anzeige
     F. Start

   Damit es schnell geht, wird schon WÄHREND der Aufnahme erkannt:
   Etwa alle 20–28 Sekunden wird an einer leisen Stelle (Sprechpause)
   ein Abschnitt abgeschnitten und an Whisper geschickt. Nach "Stopp"
   ist also nur noch der letzte Abschnitt übrig.

   Damit nichts verloren geht, wird jeder Abschnitt sofort in der
   Datenbank gesichert ('tonstuecke') und erst gelöscht, wenn sein
   Text da ist. Stürzt der Browser ab oder fehlt das Internet für die
   Spracherkennung, kann der Rest später umgewandelt werden.
   ========================================================= */

const Diktat = (() => {

  /* =========================================================
     A. Einstellungen & Speicher
     ========================================================= */
  const SAMPLE_RATE = 16000;            // Whisper erwartet 16 000 Werte pro Sekunde
  const MAX_MS = 45 * 60 * 1000;        // nach 45 Minuten hört die Aufnahme von selbst auf
  const SEGMENT_MIN = 20;               // Abschnitte sind 20 …
  const SEGMENT_MAX = 28;               // … bis 28 Sekunden lang (Whisper schafft max. 30)
  const SILENCE_RMS = 0.003;            // noch leiser = Stille → wird gar nicht erst erkannt
  const INK = '#3b5f8f';                // Kugelschreiber-Blau (wie in der Mitschrift)

  const STORE_KEY = 'schulapp.diktat';                 // { text, summary, date, parts }
  const QUALITY_KEY = 'schulapp.diktat.genauigkeit';   // 'genau' | 'schnell'

  // Sätze, die Whisper bei Stille oder Rauschen gern "erfindet"
  const INVENTED = [/untertitel(ung)?\b.*\b(zdf|ard|amara|auftrag)/i, /amara\.org/i, /vielen dank f(ü|ue)r(s| das) zu(schauen|hören)/i];

  // Anleitung, die beim Kopieren vor den Text gesetzt wird
  const PROMPT = `Fasse die folgende Mitschrift aus dem Unterricht als Lernzettel für mich zusammen.
- Auf Deutsch, kurz und klar, nur das Wichtigste (vor allem, was für Tests wichtig ist).
- Höchstens etwa 250 Wörter, damit es auf eine A4-Seite passt.
- Format: Titel mit #, Zwischenüberschriften mit ##, Stichpunkte mit -.
- Der Text kommt aus einer automatischen Spracherkennung und kann Fehler enthalten. Korrigiere offensichtliche Fehler sinnvoll.

Mitschrift:`;

  const $ = (id) => document.getElementById(id);
  const recordBtn = $('dk-record');
  const textEl = $('dk-text');
  const summaryEl = $('dk-summary');
  const qualityEl = $('dk-quality');

  function loadSaved() {
    try {
      return { text: '', summary: '', date: null, parts: [], ...JSON.parse(localStorage.getItem(STORE_KEY)) };
    } catch {
      return { text: '', summary: '', date: null, parts: [] };
    }
  }
  function store() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(saved));
    } catch (error) {
      console.warn('Diktat konnte nicht gespeichert werden:', error);
    }
  }

  let saved = loadSaved();      // Text (auch je Abschnitt) und Zusammenfassung – bleiben beim Neuladen erhalten
  let message = '';             // Hinweis unter dem Aufnahme-Knopf


  /* =========================================================
     B. Spracherkennung
     ---------------------------------------------------------
     Whisper läuft in js/whisper-worker.js. Das Modell wird erst
     geladen, wenn man zum ersten Mal aufnimmt (einmaliger Download).
     ========================================================= */
  let worker = null;
  const model = { state: 'none', percent: 0, quality: null };   // state: none | loading | ready | error
  let parts = saved.parts;     // erkannter Text je Abschnitt (in Reihenfolge)
  const waiting = new Map();    // Abschnitte, die noch nicht erkannt sind: id → Ton
  const failed = new Set();     // … davon fehlgeschlagen oder vom letzten Mal übrig (→ "Jetzt umwandeln")
  let nextId = parts.length;
  let converted = false;        // wurde seit dem Öffnen der App etwas umgewandelt? (für "Fertig.")

  function ensureModel() {
    const quality = qualityEl.value;
    if (!worker) {
      worker = new Worker('js/whisper-worker.js', { type: 'module' });
      worker.onmessage = onWorkerMessage;
      // Worker konnte gar nicht starten (z. B. Bibliothek offline nicht ladbar):
      // alles Offene gilt als fehlgeschlagen, beim nächsten Versuch gibt es einen neuen Worker
      worker.onerror = () => {
        worker.terminate();
        worker = null;
        model.state = 'error';
        for (const id of waiting.keys()) failed.add(id);
        render();
      };
    }
    if (model.quality === quality && model.state !== 'error') return;
    model.quality = quality;
    model.state = 'loading';
    model.percent = 0;
    worker.postMessage({ type: 'load', quality });
  }

  function onWorkerMessage({ data }) {
    if (data.type === 'progress') model.percent = data.percent;
    if (data.type === 'ready') model.state = 'ready';
    if (data.type === 'result') {
      parts[data.id] = cleanText(data.text);
      waiting.delete(data.id);
      converted = true;
      updateText();
      forgetAudio(data.id);   // Text ist gespeichert → Ton wird nicht mehr gebraucht
    }
    if (data.type === 'error') {
      if (data.id === undefined) model.state = 'error';   // Modell ließ sich nicht laden
      else failed.add(data.id);   // Ton bleibt in 'waiting' → "Jetzt umwandeln" schickt ihn noch einmal
      console.warn('Spracherkennung:', data.message);
    }
    render();
  }

  function cleanText(text) {
    return INVENTED.some((pattern) => pattern.test(text)) ? '' : text.trim();
  }

  // Abschnitt sichern und an Whisper schicken (Stille wird übersprungen)
  function recognize(audio) {
    if (rms(audio) < SILENCE_RMS) return;
    const id = nextId++;
    parts[id] = '';
    waiting.set(id, audio);
    keepAudio(id, audio);
    if (!worker) {
      failed.add(id);   // Spracherkennung fehlt gerade → später mit "Jetzt umwandeln"
      return;
    }
    const copy = audio.slice();
    worker.postMessage({ type: 'transcribe', id, audio: copy }, [copy.buffer]);
  }

  // "Jetzt umwandeln": Modell (falls nötig) neu laden und die offenen Abschnitte noch einmal schicken
  function retry() {
    if (model.state === 'error') model.quality = null;
    ensureModel();
    for (const id of failed) {
      const audio = waiting.get(id);
      const copy = audio.slice();
      worker.postMessage({ type: 'transcribe', id, audio: copy }, [copy.buffer]);
    }
    failed.clear();
    render();
  }

  function updateText() {
    saved.parts = parts;
    saved.text = parts.filter(Boolean).join(' ');
    store();
  }

  // Ton eines Abschnitts in der Datenbank sichern bzw. löschen.
  // Als 16-Bit-Zahlen (Int16) gespeichert: halb so viel Platz, klingt für Whisper gleich.
  function keepAudio(id, audio) {
    const int16 = new Int16Array(audio.length);
    for (let i = 0; i < audio.length; i++) int16[i] = Math.max(-1, Math.min(1, audio[i])) * 32767;
    Datenbank.put([['tonstuecke', { id, audio: int16 }]]).catch((error) => console.warn('Ton nicht gesichert:', error));
  }
  function forgetAudio(id) {
    Datenbank.remove([['tonstuecke', id]]).catch(() => {});
  }

  // Beim Start: Abschnitte, die beim letzten Mal nicht mehr umgewandelt wurden
  async function restoreAudio() {
    let pieces = [];
    try {
      pieces = await Datenbank.getAll('tonstuecke');
    } catch (error) {
      console.warn('Gesicherter Ton nicht lesbar:', error);
    }
    for (const { id, audio } of pieces) {
      const float = new Float32Array(audio.length);
      for (let i = 0; i < audio.length; i++) float[i] = audio[i] / 32768;
      waiting.set(id, float);
      failed.add(id);   // wartet auf "Jetzt umwandeln"
      if (parts[id] === undefined) parts[id] = '';
      nextId = Math.max(nextId, id + 1);
    }
    render();
  }


  /* =========================================================
     C. Aufnahme
     ========================================================= */
  let rec = null;           // laufende Aufnahme (oder null)
  let starting = false;     // wird die Aufnahme gerade gestartet? (Doppeltipp → nicht zweimal starten)

  async function start() {
    if (rec || starting) return;
    starting = true;
    try {
      await startRecording();
    } finally {
      starting = false;
    }
  }

  async function startRecording() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMessage('Das Mikrofon funktioniert nur, wenn die App über https:// geöffnet ist (z. B. GitHub Pages).');
      return;
    }
    // Audio sofort beim Tippen starten (iPad/iPhone erlauben Ton nur direkt nach einem Tipp)
    const ctx = new AudioContext();
    ctx.resume();

    if ((saved.text.trim() || saved.summary.trim() || waiting.size) &&
        !(await Rueckfrage.ask('Neues Diktat starten?', 'Der bisherige Text und die Zusammenfassung werden ersetzt.'))) {
      ctx.close();
      return;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      });
    } catch (error) {
      ctx.close();
      setMessage('Kein Zugriff auf das Mikrofon. Bitte in den Einstellungen des Browsers erlauben.');
      return;
    }

    try {
      await ctx.audioWorklet.addModule('js/aufnahme-worklet.js');
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      ctx.close();
      setMessage('Die Aufnahme konnte nicht gestartet werden.');
      return;
    }
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'aufnahme');
    const mute = ctx.createGain();   // stumm angeschlossen, damit der Browser das Worklet sicher laufen lässt
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    await ctx.resume();

    // Neues Diktat: alles Alte leeren
    parts = [];
    waiting.clear();
    failed.clear();
    nextId = 0;
    saved = { text: '', summary: '', date: new Date().toISOString(), parts };
    store();
    Datenbank.clear('tonstuecke').catch(() => {});
    textEl.value = '';
    summaryEl.value = '';
    setMessage('');

    rec = {
      stream, ctx, source, node,
      resampler: { ratio: ctx.sampleRate / SAMPLE_RATE, buffer: new Float32Array(0), pos: 0 },
      chunks: [],
      length: 0,
      startTime: performance.now(),
      timer: setInterval(tick, 250),
      wakeLock: null,
    };
    node.port.onmessage = (event) => addAudio(event.data);
    ensureModel();   // lädt parallel zur Aufnahme
    keepScreenOn();
    render();
  }

  function stop(automatic = false) {
    if (!rec) return;
    const r = rec;
    rec = null;
    clearInterval(r.timer);
    r.node.port.onmessage = null;
    r.source.disconnect();
    r.stream.getTracks().forEach((track) => track.stop());
    r.ctx.close();
    if (r.wakeLock) r.wakeLock.release().catch(() => {});
    cutSegment(r, true);   // den Rest erkennen lassen
    if (automatic) setMessage('Die Aufnahme wurde nach 45 Minuten automatisch beendet.');
    render();
  }

  // Alle 0,25 s: Zeit anzeigen und nach 45 Minuten stoppen
  function tick() {
    if (!rec) return;
    if (performance.now() - rec.startTime >= MAX_MS) stop(true);
    else renderTimer();
  }

  // Neue Mikrofon-Werte: auf 16 kHz umrechnen und sammeln; lang genug → Abschnitt abschneiden
  function addAudio(input) {
    if (!rec) return;
    const audio = resample(rec.resampler, input);
    rec.chunks.push(audio);
    rec.length += audio.length;
    if (rec.length >= SEGMENT_MAX * SAMPLE_RATE) cutSegment(rec, false);
  }

  function cutSegment(r, final) {
    const all = concat(r.chunks, r.length);
    if (final) {
      r.chunks = [];
      r.length = 0;
      if (all.length >= SAMPLE_RATE / 2) recognize(all);   // kürzer als 0,5 s → ignorieren
      return;
    }
    const cut = quietestPoint(all);
    recognize(all.slice(0, cut));
    const rest = all.slice(cut);
    r.chunks = [rest];
    r.length = rest.length;
  }

  // Die leiseste Stelle (0,3 s) zwischen 20 und 28 Sekunden – dort ist meist eine Sprechpause
  function quietestPoint(audio) {
    const frame = SAMPLE_RATE / 50;   // 20 ms
    const windowFrames = 15;          // 0,3 s
    const from = Math.floor((SEGMENT_MIN * SAMPLE_RATE) / frame);
    const to = Math.floor(Math.min(audio.length, SEGMENT_MAX * SAMPLE_RATE) / frame) - windowFrames;
    const energy = [];
    for (let f = from; f < to + windowFrames; f++) {
      let sum = 0;
      for (let i = f * frame; i < (f + 1) * frame; i++) sum += audio[i] * audio[i];
      energy.push(sum);
    }
    let best = 0;
    let bestSum = Infinity;
    let windowSum = energy.slice(0, windowFrames).reduce((a, b) => a + b, 0);
    for (let k = 0; k + windowFrames <= energy.length; k++) {
      if (k > 0) windowSum += energy[k + windowFrames - 1] - energy[k - 1];
      if (windowSum < bestSum) {
        bestSum = windowSum;
        best = k;
      }
    }
    return (from + best + Math.floor(windowFrames / 2)) * frame;
  }

  // Umrechnen auf 16 kHz: Mittelwert der Werte rund um jeden neuen Messpunkt
  // (glättet dabei gleich, damit keine Störgeräusche entstehen)
  function resample(r, input) {
    const buffer = new Float32Array(r.buffer.length + input.length);
    buffer.set(r.buffer);
    buffer.set(input, r.buffer.length);
    const half = r.ratio / 2;
    const out = [];
    let pos = r.pos;
    while (pos + half < buffer.length) {
      const a = Math.max(0, Math.floor(pos - half));
      const b = Math.min(buffer.length, Math.max(a + 1, Math.ceil(pos + half)));
      let sum = 0;
      for (let i = a; i < b; i++) sum += buffer[i];
      out.push(sum / (b - a));
      pos += r.ratio;
    }
    const keep = Math.max(0, Math.floor(pos - half) - 1);   // was noch gebraucht wird, aufheben
    r.buffer = buffer.slice(keep);
    r.pos = pos - keep;
    return Float32Array.from(out);
  }

  function concat(chunks, length) {
    const all = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      all.set(chunk, offset);
      offset += chunk.length;
    }
    return all;
  }

  function rms(audio) {
    let sum = 0;
    for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i];
    return Math.sqrt(sum / Math.max(1, audio.length));
  }

  // Bildschirm während der Aufnahme anlassen (sonst stoppt das iPad das Mikrofon)
  async function keepScreenOn() {
    if (!rec || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    try {
      rec.wakeLock = await navigator.wakeLock.request('screen');
    } catch (error) {
      console.warn('Bildschirm-Sperre nicht verfügbar:', error);
    }
  }


  /* =========================================================
     D. Kopieren, Einfügen, Aufschreiben
     ========================================================= */

  async function copyForClaude() {
    const text = textEl.value.trim();
    if (!text) return;
    const full = PROMPT + '\n' + text;
    try {
      await navigator.clipboard.writeText(full);
    } catch {
      // Ersatzweg für ältere Browser: über ein unsichtbares Textfeld kopieren
      const helper = document.createElement('textarea');
      helper.value = full;
      document.body.append(helper);
      helper.select();
      const ok = document.execCommand('copy');
      helper.remove();
      if (!ok) {
        setMessage('Kopieren ging nicht automatisch – bitte den Text markieren und kopieren.');
        return;
      }
    }
    flash($('dk-copy'), 'Kopiert ✓');
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) return;
      summaryEl.value = text;
      saved.summary = text;
      store();
      render();
    } catch {
      summaryEl.focus();
      setMessage('Einfügen ging nicht automatisch – lange ins Feld tippen und „Einfügen“ wählen.');
    }
  }

  // Zusammenfassung als Handschrift auf neue Mitschrift-Blätter schreiben
  async function writeToMitschrift() {
    const text = summaryEl.value.trim();
    if (!text) return;

    // Name: die Überschrift der Zusammenfassung (falls es eine gibt), sonst "Zusammenfassung 3. Dez."
    const title = (text.match(/^\s*#\s+(.+)$/m) || [])[1];
    const date = saved.date ? new Date(saved.date) : new Date();
    const suggestion = title
      ? title.replace(/[*_`]/g, '').trim().slice(0, 80)
      : 'Zusammenfassung ' + date.toLocaleDateString('de-AT', { day: 'numeric', month: 'short' });
    const name = await Namensfenster.ask({ title: 'Auf Mitschrift schreiben', placeholder: 'Name des Blattes', confirm: 'Weiter', value: suggestion });
    if (!name) return;
    const choice = await Ordner.chooseFolder('diktat');   // Ordner aussuchen; "Abbrechen" führt zurück hierher
    if (!choice) return;

    let pages;
    try {
      pages = await Handschrift.write(text, { color: INK });
    } catch (error) {
      alert('Die Handschrift konnte nicht geladen werden.\n' + error);
      return;
    }

    // Blätter speichern (alle auf einmal), bei mehreren Seiten "(1/2)", "(2/2)" …
    const ids = [];
    try {
      const entries = await Datenbank.getAll('eintraege');
      let order = Ordnerbaum.nextOrder(entries, choice.parentId);
      const items = [];
      pages.forEach((page, i) => {
        page.id = Datenbank.newId();
        ids.push(page.id);
        const pageName = pages.length > 1 ? `${name} (${i + 1}/${pages.length})` : name;
        items.push(['blaetter', page], ['eintraege', { id: page.id, kind: 'sheet', name: pageName, parentId: choice.parentId, order: order++ }]);
      });
      await Datenbank.put(items);
    } catch (error) {
      alert('Speichern hat leider nicht geklappt.\n' + error);
      return;
    }

    showModule('mitschrift');   // showModule kommt aus app.js
    await Mitschrift.openSeries(ids, 0);
  }


  /* =========================================================
     E. Anzeige
     ========================================================= */

  function setMessage(text) {
    message = text;
    render();
  }

  function flash(button, text) {
    const old = button.dataset.label || button.textContent;
    button.dataset.label = old;
    button.textContent = text;
    setTimeout(() => (button.textContent = old), 1400);
  }

  const two = (n) => String(n).padStart(2, '0');
  function formatTime(ms) {
    const s = Math.floor(ms / 1000);
    return `${two(Math.floor(s / 60))}:${two(s % 60)}`;
  }

  function renderTimer() {
    $('dk-timer').textContent = rec ? `${formatTime(performance.now() - rec.startTime)} / 45:00` : '';
  }

  function render() {
    const recording = Boolean(rec);
    const open = waiting.size;                  // noch nicht fertig erkannt (inkl. fehlgeschlagen)
    const busy = open - failed.size;            // davon gerade in Arbeit

    recordBtn.classList.toggle('is-recording', recording);
    $('dk-record-label').textContent = recording ? 'Stopp' : 'Neues Diktat aufnehmen';
    $('dk-timer').hidden = !recording;
    renderTimer();
    document.querySelector('.nav-item[data-module="diktat"]').classList.toggle('is-recording', recording);
    qualityEl.disabled = recording || open > 0;

    // Statuszeile: Modell laden → Aufnahme → noch zu erkennen → fertig
    let status = '';
    if (model.state === 'loading') status = `Spracherkennung wird geladen … ${model.percent} % (nur beim ersten Mal)`;
    else if (model.state === 'error' && recording) status = 'Die Spracherkennung konnte nicht geladen werden (kein Internet?). Die Aufnahme wird trotzdem gesichert und kann später umgewandelt werden.';
    else if (model.state === 'error') status = 'Die Spracherkennung konnte nicht geladen werden. Internetverbindung prüfen, dann „Jetzt umwandeln“.';
    else if (busy > 0) status = `Wird in Text umgewandelt … noch ${busy === 1 ? '1 Abschnitt' : busy + ' Abschnitte'}`;
    else if (failed.size > 0) status = `${failed.size === 1 ? '1 Abschnitt ist' : failed.size + ' Abschnitte sind'} noch nicht in Text umgewandelt (gesichert).`;
    else if (recording) status = 'Aufnahme läuft. Der Text erscheint nach und nach.';
    else if (converted && saved.text) status = 'Fertig.';   // nur direkt nach dem Umwandeln
    if (recording) status += ' Bildschirm an und App offen lassen.';
    $('dk-status').textContent = status;
    $('dk-message').textContent = message;
    $('dk-message').hidden = !message;
    $('dk-retry').hidden = recording || (failed.size === 0 && !(model.state === 'error' && open > 0));

    // Text nur ersetzen, wenn man gerade nicht selbst darin schreibt
    if ((document.activeElement !== textEl || textEl.readOnly) && textEl.value !== saved.text) {
      textEl.value = saved.text;
      textEl.scrollTop = textEl.scrollHeight;   // neuer Text unten → mitscrollen
    }
    textEl.readOnly = recording || busy > 0;
    $('dk-copy').disabled = !saved.text.trim() || recording || busy > 0;
    $('dk-write').disabled = !summaryEl.value.trim();
  }


  /* =========================================================
     F. Start
     ========================================================= */

  function init() {
    qualityEl.value = localStorage.getItem(QUALITY_KEY) === 'schnell' ? 'schnell' : 'genau';
    qualityEl.addEventListener('change', () => localStorage.setItem(QUALITY_KEY, qualityEl.value));
    textEl.value = saved.text;
    summaryEl.value = saved.summary;

    recordBtn.addEventListener('click', () => (rec ? stop() : start()));
    $('dk-retry').addEventListener('click', retry);
    $('dk-copy').addEventListener('click', copyForClaude);
    $('dk-paste').addEventListener('click', paste);
    $('dk-write').addEventListener('click', writeToMitschrift);

    // Selbst geändert → merken
    textEl.addEventListener('input', () => {
      saved.text = textEl.value;
      store();
      render();
    });
    summaryEl.addEventListener('input', () => {
      saved.summary = summaryEl.value;
      store();
      render();
    });

    document.addEventListener('visibilitychange', () => {
      if (!rec) return;
      // Bildschirm-Sperre geht beim Wechsel in eine andere App verloren → zurückholen
      if (document.visibilityState === 'visible') keepScreenOn();
      // App wird verlassen → bisherigen Ton sofort sichern (falls der Browser die Seite beendet)
      else cutSegment(rec, true);
    });
    // Warnen, bevor eine laufende Aufnahme durch Schließen endet
    window.addEventListener('beforeunload', (event) => {
      if (!rec) return;
      event.preventDefault();
      event.returnValue = '';
    });
    render();
    restoreAudio();
  }

  // Läuft gerade eine Aufnahme oder Umwandlung? (dann darf die Seite nicht neu laden, siehe app.js)
  const isBusy = () => Boolean(rec) || waiting.size > failed.size;

  return { init, isBusy };
})();

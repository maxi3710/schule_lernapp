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

  // Lautstärke (0 = Stille, 1 = Maximum), gemessen an den lauten Stellen eines Abschnitts
  const SILENCE_LEVEL = 0.0012;         // noch leiser = Stille → wird gar nicht erst erkannt
  const TARGET_LEVEL = 0.1;             // leisere Abschnitte werden bis hierhin verstärkt …
  const MAX_GAIN = 30;                  // … aber höchstens 30-fach

  // Wächter während der Aufnahme
  const NO_AUDIO_MS = 2000;             // so lange keine Werte vom Mikrofon → Problem
  const ONLY_ZEROS_MS = 3000;           // so lange nur exakt 0 (Mikrofon stumm) → Problem

  const STORE_KEY = 'schulapp.diktat';                 // { text, summary, date, parts }
  const QUALITY_KEY = 'schulapp.diktat.genauigkeit';   // 'genau' | 'schnell'

  // Sätze, die Whisper bei Stille oder Rauschen gern "erfindet"
  const INVENTED = [/untertitel(ung)?\b.*\b(zdf|ard|amara|auftrag|funk)/i, /amara\.org/i, /vielen dank f(ü|ue)r(s| das) zu(schauen|hören)/i,
    /^\W*(copyright\s+)?(wdr|swr|ndr|zdf|ard)\s+20\d\d\W*$/i];

  // Wörter, an denen man Geräusch-Beschreibungen in Klammern erkennt, z. B. "(Applaus)"
  const SOUNDS = /musik|applaus|lach|gelächter|husten|geräusch|stille|unverständlich|klingel|glocke|seufz|räusper|atm/i;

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
  let session = 0;              // Nummer der aktuellen Aufnahme – Ergebnisse älterer Aufnahmen werden verworfen
  let converted = false;        // wurde seit dem Öffnen der App etwas umgewandelt? (für "Fertig.")
  let stats = null;             // zur letzten Aufnahme: { sound, quiet, sent, long } → Hinweis, falls kein Text kam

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
    // Antwort zu einem Abschnitt, den es nicht mehr gibt (inzwischen neue Aufnahme) → verwerfen
    if (data.id !== undefined && (data.session !== session || !waiting.has(data.id))) return;
    if (data.type === 'loading') {   // Worker lädt (z. B. beim Wechsel vom Grafikchip auf den Prozessor)
      model.state = 'loading';
      model.percent = 0;
    }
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

  // Erfundenes entfernen: Geräusch-Beschreibungen wie "* Geräusche *", "[Musik]", "(Applaus)"
  // und typische Sätze, die Whisper bei Stille oder Rauschen ausgibt
  function cleanText(text) {
    const cleaned = text
      .replace(/\*[^*]{0,40}\*|\[[^\]]{0,40}\]/g, ' ')                                  // * … * und [ … ]
      .replace(/\(([^)]{0,40})\)/g, (all, inside) => (SOUNDS.test(inside) ? ' ' : all))   // ( … ) nur mit Geräusch-Wort
      .replace(/\s+/g, ' ')
      .trim();
    return INVENTED.some((pattern) => pattern.test(cleaned)) ? '' : cleaned;
  }

  // Abschnitt verstärken (falls leise), sichern und an Whisper schicken (Stille wird übersprungen)
  function recognize(audio) {
    const level = speechLevel(audio);
    if (level < SILENCE_LEVEL) {
      stats.quiet++;
      return;
    }
    amplify(audio, Math.min(MAX_GAIN, TARGET_LEVEL / level));
    const id = nextId++;
    parts[id] = '';
    waiting.set(id, audio);
    keepAudio(id, audio);
    stats.sent++;
    if (worker) send(id, audio);
    else failed.add(id);   // Spracherkennung fehlt gerade → später mit "Jetzt umwandeln"
  }

  function send(id, audio) {
    const copy = audio.slice();   // die Kopie wandert zum Worker, das Original bleibt für "Jetzt umwandeln"
    worker.postMessage({ type: 'transcribe', id, session, audio: copy }, [copy.buffer]);
  }

  // "Jetzt umwandeln": Modell (falls nötig) neu laden und die offenen Abschnitte noch einmal schicken
  function retry() {
    if (model.state === 'error') model.quality = null;
    ensureModel();
    for (const id of failed) send(id, waiting.get(id));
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
    const startSession = session;
    let pieces = [];
    try {
      pieces = await Datenbank.getAll('tonstuecke');
    } catch (error) {
      console.warn('Gesicherter Ton nicht lesbar:', error);
    }
    if (session !== startSession) return;   // inzwischen neu aufgenommen → der alte Ton ist schon gelöscht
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
    // iPad/iPhone erlauben Ton nur direkt nach einem Tipp → Audio jetzt sofort starten
    // und dem System gleich sagen, dass aufgenommen wird
    setAudioSession('play-and-record');
    const ctx = new AudioContext();
    ctx.resume().catch(() => {});
    const cancel = (text = '') => {
      ctx.close().catch(() => {});
      setAudioSession('auto');
      if (text) setMessage(text);
    };

    if ((saved.text.trim() || saved.summary.trim() || waiting.size) &&
        !(await Rueckfrage.ask('Neues Diktat starten?', 'Der bisherige Text und die Zusammenfassung werden ersetzt.'))) {
      return cancel();
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      });
    } catch (error) {
      return cancel(microphoneError(error));
    }

    let audio;
    try {
      audio = await connect(ctx, stream);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      return cancel('Die Aufnahme konnte nicht gestartet werden.');
    }

    // Neues Diktat: alles Alte leeren
    session++;
    parts = [];
    waiting.clear();
    failed.clear();
    nextId = 0;
    saved = { text: '', summary: '', date: new Date().toISOString(), parts };
    store();
    Datenbank.clear('tonstuecke').catch(() => {});
    textEl.value = '';
    summaryEl.value = '';
    stats = { sound: false, quiet: 0, sent: 0, long: false };

    const now = performance.now();
    rec = {
      stream,
      audio,                 // Audio-Verbindung: { ctx, source, node, resampler }
      chunks: [],
      length: 0,
      startTime: now,
      lastPacket: now,       // wann kamen zuletzt Werte vom Mikrofon …
      lastSound: now,        // … und wann zuletzt Werte, die nicht exakt 0 sind?
      level: 0,              // aktuelle Lautstärke (für die Anzeige)
      warning: '',           // Hinweis, falls das Mikrofon keinen Ton liefert
      rebuilt: false,        // wurde die Audio-Verbindung schon einmal neu aufgebaut?
      timer: setInterval(tick, 250),
      wakeLock: null,
    };
    listen(audio);
    // Mikrofon vom System beendet (z. B. eine andere App braucht es) → Aufnahme sauber beenden
    stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => {
      if (rec && rec.stream === stream) stop('Das Mikrofon wurde vom Gerät beendet (z. B. durch eine andere App). Der Ton bis hierhin ist gesichert.');
    }));
    document.addEventListener('pointerdown', wakeAudio);
    setMessage('');
    ensureModel();   // lädt parallel zur Aufnahme
    keepScreenOn();
  }

  // Verständlicher Hinweis, warum das Mikrofon nicht startet
  function microphoneError(error) {
    if (error.name === 'NotAllowedError' && window.self !== window.top) {
      return 'In dieser Vorschau ist das Mikrofon gesperrt. Bitte die App direkt im Browser öffnen (z. B. über GitHub Pages).';
    }
    if (error.name === 'NotAllowedError') {
      return 'Kein Zugriff auf das Mikrofon. Safari am iPad: in der Adressleiste auf „aA“ → Website-Einstellungen → Mikrofon → Erlauben.';
    }
    if (error.name === 'NotFoundError') return 'Es wurde kein Mikrofon gefunden.';
    return 'Das Mikrofon konnte nicht gestartet werden. Vielleicht benutzt es gerade eine andere App.';
  }

  // iPad/iPhone (Safari 17+): dem System sagen, ob gerade aufgenommen wird
  function setAudioSession(type) {
    if (navigator.audioSession) navigator.audioSession.type = type;
  }

  // Audio-Verbindung: Mikrofon → Worklet (reicht die Werte weiter) → stumm an den Ausgang.
  // Stumm angeschlossen, damit der Browser das Worklet sicher laufen lässt.
  async function connect(ctx, stream) {
    await ctx.audioWorklet.addModule('js/aufnahme-worklet.js');
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'aufnahme');
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    await resumeAudio(ctx);
    const resampler = { ratio: ctx.sampleRate / SAMPLE_RATE, buffer: new Float32Array(0), pos: 0 };
    return { ctx, source, node, resampler };
  }

  function listen(audio) {
    audio.node.port.onmessage = (event) => addAudio(audio, event.data);
  }

  function disconnect(audio) {
    audio.node.port.onmessage = null;
    audio.source.disconnect();
    audio.ctx.close().catch(() => {});
  }

  // Audio starten – auf dem iPad wartet resume() ohne Tipp womöglich ewig, daher höchstens 1,5 s
  function resumeAudio(ctx) {
    return Promise.race([ctx.resume().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))]);
  }

  // Ein Tipp irgendwo weckt angehaltenen Ton wieder auf (iPad: nach Anruf, Siri, Bildschirmsperre …)
  function wakeAudio() {
    if (rec && rec.audio.ctx.state !== 'running') rec.audio.ctx.resume().catch(() => {});
  }

  function stop(note = '') {
    if (!rec) return;
    const r = rec;
    rec = null;
    clearInterval(r.timer);
    document.removeEventListener('pointerdown', wakeAudio);
    disconnect(r.audio);
    r.stream.getTracks().forEach((track) => track.stop());
    setAudioSession('auto');
    if (r.wakeLock) r.wakeLock.release().catch(() => {});
    stats.long = performance.now() - r.startTime > NO_AUDIO_MS;
    cutSegment(r, true);   // den Rest erkennen lassen
    setMessage(note);
  }

  // Alle 0,25 s: Zeit und Lautstärke anzeigen, Mikrofon überwachen, nach 45 Minuten stoppen
  function tick() {
    if (!rec) return;
    const now = performance.now();
    if (now - rec.startTime >= MAX_MS) {
      stop('Die Aufnahme wurde nach 45 Minuten automatisch beendet.');
      return;
    }
    watchMicrophone(rec, now);
    renderTimer();
  }

  // Kommt vom Mikrofon kein Ton (oder nur exakt 0)? Dann einmal die Audio-Verbindung neu
  // aufbauen und, falls das nicht hilft, einen Hinweis zeigen. Kommt wieder Ton, verschwindet er.
  function watchMicrophone(r, now) {
    const noAudio = now - r.lastPacket > NO_AUDIO_MS;
    const onlyZeros = !noAudio && now - r.lastSound > ONLY_ZEROS_MS;
    if ((noAudio || onlyZeros) && !r.rebuilt) {
      r.rebuilt = true;
      rebuild(r);
      return;
    }
    let warning = '';
    if (noAudio) warning = 'Vom Mikrofon kommt gerade kein Ton. Tippe einmal irgendwo auf den Bildschirm. Hilft das nicht: Stopp und neu aufnehmen.';
    else if (onlyZeros) warning = 'Das Mikrofon liefert nur Stille. Vielleicht benutzt es gerade eine andere App.';
    if (warning !== r.warning) {
      r.warning = warning;
      render();
    }
  }

  // Neue Audio-Verbindung zum selben Mikrofon (hilft, wenn Safari den Ton angehalten hat)
  async function rebuild(r) {
    r.lastPacket = r.lastSound = performance.now();   // dem neuen Versuch Zeit geben
    const ctx = new AudioContext();
    let audio;
    try {
      audio = await connect(ctx, r.stream);
    } catch {
      ctx.close().catch(() => {});
      return;
    }
    if (rec !== r) {   // inzwischen gestoppt
      disconnect(audio);
      return;
    }
    const old = r.audio;
    r.audio = audio;
    listen(audio);
    disconnect(old);
  }

  // Neue Mikrofon-Werte: Lautstärke merken, auf 16 kHz umrechnen und sammeln;
  // lang genug → Abschnitt abschneiden
  function addAudio(audio, input) {
    const r = rec;
    if (!r || r.audio !== audio) return;   // Werte einer alten Audio-Verbindung
    const now = performance.now();
    const level = rms(input);
    r.lastPacket = now;
    if (level > 0.000001) {   // nicht nur exakt 0
      r.lastSound = now;
      stats.sound = true;
    }
    r.level = Math.max(level, r.level * 0.7);   // Anzeige fällt langsam ab
    const samples = resample(audio.resampler, input);
    r.chunks.push(samples);
    r.length += samples.length;
    if (r.length >= SEGMENT_MAX * SAMPLE_RATE) cutSegment(r, false);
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

  // Lautstärke der lauten Stellen: Lautstärke je 20 ms, davon der Wert, den nur 10 % übertreffen.
  // (Der Durchschnitt wäre bei Sprache mit vielen Pausen zu niedrig.)
  function speechLevel(audio) {
    const frame = SAMPLE_RATE / 50;
    const levels = [];
    for (let i = 0; i + frame <= audio.length; i += frame) levels.push(rms(audio.subarray(i, i + frame)));
    if (!levels.length) return rms(audio);
    levels.sort((a, b) => a - b);
    return levels[Math.floor(levels.length * 0.9)];
  }

  // Leise Abschnitte lauter machen (nie leiser), ohne zu übersteuern – Whisper erkennt dann mehr
  function amplify(audio, gain) {
    if (gain <= 1) return;
    for (let i = 0; i < audio.length; i++) audio[i] = Math.max(-1, Math.min(1, audio[i] * gain));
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
      pages = await Handschrift.write(text);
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
    // Lautstärke als Balken: −60 dB (sehr leise) = leer, −10 dB (laut) = voll
    const db = 20 * Math.log10((rec ? rec.level : 0) + 1e-9);
    $('dk-level-fill').style.width = `${Math.max(0, Math.min(100, ((db + 60) / 50) * 100))}%`;
  }

  // Aufnahme vorbei, alles umgewandelt, aber kein Text? Dann sagen, woran es lag.
  function emptyHint() {
    if (!stats || !stats.long || rec || waiting.size || saved.text.trim()) return '';
    if (!stats.sound) return 'Vom Mikrofon kam kein Ton. Prüfe, ob eine andere App das Mikrofon benutzt, und versuche es noch einmal.';
    if (!stats.sent) return 'Die Aufnahme war zu leise, es wurde nichts erkannt. Bitte näher ans Mikrofon.';
    return 'Es wurde Ton aufgenommen, aber keine Sprache erkannt. Bitte deutlicher oder näher am Mikrofon sprechen.';
  }

  function render() {
    const recording = Boolean(rec);
    const open = waiting.size;                  // noch nicht fertig erkannt (inkl. fehlgeschlagen)
    const busy = open - failed.size;            // davon gerade in Arbeit

    recordBtn.classList.toggle('is-recording', recording);
    $('dk-record-label').textContent = recording ? 'Stopp' : 'Neues Diktat aufnehmen';
    $('dk-timer').hidden = !recording;
    $('dk-level').hidden = !recording;
    renderTimer();
    document.querySelector('.nav-item[data-module="diktat"]').classList.toggle('is-recording', recording);
    qualityEl.disabled = recording || busy > 0;   // bei wartenden Abschnitten umstellbar (z. B. auf "Schnell", falls "Genau" nicht lädt)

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
    const note = message || (rec && rec.warning) || emptyHint();
    $('dk-message').textContent = note;
    $('dk-message').hidden = !note;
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
      // Zurück in der App: Bildschirm-Sperre (geht beim Wechsel verloren) zurückholen
      // und angehaltenen Ton gleich wieder starten (sonst erst beim nächsten Tipp)
      if (document.visibilityState === 'visible') {
        keepScreenOn();
        wakeAudio();
      }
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

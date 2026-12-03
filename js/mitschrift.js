/* =========================================================
   Mitschrift-Modul
   ---------------------------------------------------------
   Handschriftlich schreiben und zeichnen wie auf Papier.
     1. Blatt & Größe (scharf auf jedem Bildschirm)
     2. Striche malen (geglättet, Stiftdruck, Bleistift-Körnung)
     3. Eingabe: Zeichnen mit Maus, Finger oder Stift
     4. Radierer (normal + Objektradierer)
     5. Lineal
     6. Stift-Menü
     7. Rückgängig / Wiederherstellen
     8. Speichern (IndexedDB)
     9. Blätter-Reihe (aus dem Kalender: wischen/Pfeile)
    10. Start

   Striche werden als Daten gespeichert, nicht als Bild:
   { tool, color, width, pressure, points: [{ x, y, p }, …], box }
   x/y sind "Blatt-Einheiten" (die kurze A4-Seite ist 1000 breit),
   p ist der Stiftdruck von 0 bis 1, box der Rahmen um den Strich.
   Dazu kommen geschriebene Buchstaben aus js/handschrift.js:
   { tool: 'schrift', color, polys: [[x, y, x, y, …], …], box }
   (Umrisse; werden gefüllt und beim Radieren ganz entfernt).
   ========================================================= */

const Mitschrift = (() => {

  /* ---------- Einstellungen ---------- */
  const A4_SHORT = 1000;            // kurze A4-Seite in Blatt-Einheiten
  const A4_LONG = 1414;             // lange A4-Seite (Verhältnis 1 : √2)
  const MIN_POINT_DISTANCE = 0.75;  // CSS-Pixel: noch kleinere Bewegungen ergeben keinen neuen Punkt

  // Gedämpfte Stiftfarben
  const COLORS = [
    { name: 'Schwarz', value: '#2b2b2e' },
    { name: 'Grau', value: '#6e6e73' },
    { name: 'Blau', value: '#3b5f8f' },
    { name: 'Grün', value: '#4d7a52' },
    { name: 'Rot', value: '#a64a44' },
    { name: 'Ocker', value: '#b8892f' },
  ];

  // Fünf Dicken je Stift (CSS-Pixel)
  const PEN_SIZES = {
    bleistift: [1, 1.7, 2.5, 3.8, 5.5],
    kugelschreiber: [1, 1.7, 2.5, 3.8, 5.5],
    farbstift: [3, 5, 8, 12, 17],
  };
  // Körnung: jedes Pixel deckt zufällig zwischen min und max (Kugelschreiber: volle Farbe)
  const INK = {
    bleistift: { min: 0.45, max: 1 },
    farbstift: { min: 0.15, max: 0.75 },
  };

  const ERASER_SIZES = [10, 18, 28, 42, 60];  // Durchmesser des normalen Radierers (CSS-Pixel)
  const OBJECT_ERASER_RADIUS = 6;             // so genau muss der Objektradierer treffen (CSS-Pixel)
  const RULER_SNAP_DISTANCE = 24;             // so nah an der Linealkante wird ein Strich gerade (CSS-Pixel)
  const PALM_SIZE = 60;                       // größere Berührungen sind ein Handballen (CSS-Pixel)
  const MENU_CIRCLE = 46;                     // Durchmesser des schwarzen Kreises (wie im CSS)
  const ZOOM_STEP = 0.25;                     // Zoom-Knöpfe: je 25 % der normalen Größe
  const ZOOM_MIN = 0.5;                       // 50 %
  const ZOOM_MAX = 3;                         // 300 %
  const MAX_CANVAS_PIXELS = 16e6;             // größer darf ein Canvas nicht werden (Safari auf iPad/iPhone: höchstens ca. 16,7 Mio.)
  const OVERSAMPLE = 2;                       // so viel feiner als der Bildschirm wird gemalt → glattere, schönere Schrift

  const HISTORY_LIMIT = 100;                  // so viele Schritte kann man höchstens zurück

  const LAST_SHEET_KEY = 'schulapp.mitschrift.zuletzt';
  const MENU_POS_KEY = 'schulapp.mitschrift.menue';
  const PEN_USED_KEY = 'schulapp.mitschrift.stift';

  /* ---------- HTML-Elemente ---------- */
  const $ = (id) => document.getElementById(id);
  const desk = $('ms-desk');
  const paper = $('ms-paper');
  const baseCanvas = $('ms-canvas');   // unten: alle fertigen Striche
  const liveCanvas = $('ms-live');     // oben: nur der Strich, der gerade entsteht
  const baseCtx = baseCanvas.getContext('2d', { alpha: false });
  const liveCtx = liveCanvas.getContext('2d');
  const rulerEl = $('ms-ruler');
  const eraserCursor = $('ms-eraser-cursor');
  const menuEl = $('pen-menu');
  const circleEl = $('pen-circle');
  const toolsEl = $('pen-tools');
  const optionsEl = $('pen-options');
  const optModes = $('opt-modes');
  const optColors = $('opt-colors');
  const optSizes = $('opt-sizes');
  const saveBtn = $('ms-save');
  const titleEl = $('ms-title');
  const orientationBtn = $('ms-orientation');
  const pagerEl = $('ms-pager');
  const undoBtn = $('ms-undo');
  const redoBtn = $('ms-redo');

  /* ---------- Werkzeuge ---------- */
  let activeTool = null;   // null = nichts gewählt → es wird nichts gezeichnet
  const pens = {
    bleistift: { color: COLORS[0].value, size: 2 },        // size 2 = mittlere Dicke
    kugelschreiber: { color: COLORS[2].value, size: 2 },
    farbstift: { color: COLORS[4].value, size: 2 },
  };
  const eraser = { mode: 'normal', size: 2 };              // mode: 'normal' | 'objekt'
  const ruler = { visible: false, fx: 0.5, fy: 0.5, angle: 0 };   // Mitte als Anteil vom Blatt, Winkel in Grad

  /* ---------- Zustand ---------- */
  let started = false;
  let ready = false;          // erst zeichnen, wenn das letzte Blatt geladen ist
  let sheet = null;           // Inhalt des aktuellen Blattes { id, width, height, strokes }
  let info = { name: '', parentId: null };   // Name und Ort (Ordner-id, null = oberste Ebene)
  let loading = null;         // läuft gerade das Laden des zuletzt benutzten Blattes?
  let scale = 1;              // Canvas-Pixel pro Blatt-Einheit
  let grainPixel = 1;         // so viele Canvas-Pixel ist ein Körnchen von Bleistift/Farbstift groß
  let liveBox = null;         // Bereich der oberen Ebene, in dem zuletzt gemalt wurde (nur der wird geleert)
  let paperBox = null;        // Lage des Blattes auf dem Tisch (CSS-Pixel)
  let fitWidth = 0;           // so breit ist das Blatt bei Zoom 100 % (passt genau auf den Tisch)
  let view = { zoom: 1, cx: 0.5, cy: 0.5 };   // Zoom und welcher Punkt des Blattes (Anteil 0 … 1) in der Tischmitte liegt
  let pinch = null;           // laufendes Zoomen mit zwei Fingern (oder null)
  const touches = new Map();  // Finger auf dem Tisch: pointerId → Position
  let resizeTimer = 0;
  let gesture = null;         // laufende Berührung auf dem Blatt (oder null)
  let current = null;         // Strich, der gerade gezeichnet wird
  let predicted = [];         // vorausgesagte Punkte (nur Anzeige, werden nie gespeichert)
  let dirtyBox = null;        // Bereich, der neu gemalt werden muss (z. B. nach dem Radieren)
  let frameRequested = false;
  let changes = 0;            // Änderungen am Blatt …
  let savedChanges = 0;       // … und wie viele davon schon gespeichert sind
  let penUsed = localStorage.getItem(PEN_USED_KEY) === '1';
  let menuPos = loadMenuPos();
  let menuDrag = null;
  let ignoreCircleClick = false;
  let idleIcon = '';
  let rulerGesture = null;
  let saveTimer = 0;
  let series = null;          // Blätter-Reihe: { ids, index } – oder null
  let seriesBusy = false;     // wird gerade zum nächsten Blatt geblättert?
  let swipe = null;           // laufendes Wischen zum Blättern (oder null)
  let undoStack = [];         // frühere Zustände des Blattes (für "Rückgängig")
  let redoStack = [];         // rückgängig gemachte Zustände (für "Wiederherstellen")
  const rulerPointers = new Map();   // Finger/Maus auf dem Lineal: pointerId → Position
  const grainTiles = new Map();
  const patterns = new WeakMap();    // Canvas → { scale, cache } mit fertigen Körnungs-Mustern

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const pxToUnits = (px) => (px * sheet.width) / paperBox.width;   // CSS-Pixel → Blatt-Einheiten


  /* =========================================================
     1. Blatt & Größe
     ========================================================= */

  // Neues leeres Blatt: im Querformat A4 quer, sonst A4 hochkant
  function newSheet() {
    const landscape = desk.clientWidth > desk.clientHeight;
    return {
      id: Datenbank.newId(),
      width: landscape ? A4_LONG : A4_SHORT,
      height: landscape ? A4_SHORT : A4_LONG,
      strokes: [],
    };
  }

  // Blatt auf den Tisch legen: bei Zoom 100 % so groß wie möglich und mittig
  // (Seitenverhältnis bleibt, im Querformat ist links und rechts mehr Tisch zu sehen).
  // Die Größe wird auf ganze Gerätepixel gerundet, damit nichts unscharf wird.
  function fitPaper(immediately) {
    const deskWidth = desk.clientWidth;
    const deskHeight = desk.clientHeight;
    const margin = Math.min(deskWidth, deskHeight) < 500 ? 10 : 24;   // Rand ringsum
    const availWidth = deskWidth - 2 * margin;
    const availHeight = deskHeight - 2 * margin;
    if (availWidth <= 0 || availHeight <= 0) return;   // Bereich gerade unsichtbar

    const dpr = window.devicePixelRatio || 1;
    const ratio = sheet.width / sheet.height;
    fitWidth = Math.min(availWidth, availHeight * ratio);
    const width = Math.round(fitWidth * view.zoom * dpr) / dpr;
    const height = Math.round((width / ratio) * dpr) / dpr;
    view.cx = keepInside(view.cx, width, deskWidth, margin);
    view.cy = keepInside(view.cy, height, deskHeight, margin);
    const left = Math.round((deskWidth / 2 - view.cx * width) * dpr) / dpr;
    const top = Math.round((deskHeight / 2 - view.cy * height) * dpr) / dpr;

    paperBox = { left, top, width, height };
    paper.style.width = width + 'px';
    paper.style.height = height + 'px';
    paper.style.transform = `translate(${left}px, ${top}px)`;
    if (gesture) gesture.rect = paper.getBoundingClientRect();
    placeRuler();
    placeMenu();
    showOrientation();

    // Die Canvas-Auflösung erst anpassen, wenn sich die Größe nicht mehr ändert
    // (z. B. während die Seitenleiste ein-/ausfährt oder gezoomt wird). Bis dahin wird nur gestreckt.
    clearTimeout(resizeTimer);
    if (immediately) resizeCanvases();
    else resizeTimer = setTimeout(resizeCanvases, 150);
  }

  // Welcher Punkt des Blattes darf in der Tischmitte liegen?
  // Passt das Blatt auf den Tisch: genau seine Mitte (0.5). Ist es größer (hineingezoomt):
  // nur so weit verschoben, dass am Rand höchstens 'margin' Tisch zu sehen ist.
  function keepInside(center, size, deskSize, margin) {
    if (size <= deskSize - 2 * margin) return 0.5;
    const limit = (deskSize / 2 - margin) / size;
    return clamp(center, limit, 1 - limit);
  }

  // Zoomen, sodass der Punkt (x, y) auf dem Tisch an derselben Stelle des Blattes bleibt
  function zoomTo(zoom, x = desk.clientWidth / 2, y = desk.clientHeight / 2) {
    if (!paperBox) return;
    const fx = (x - paperBox.left) / paperBox.width;   // diese Stelle des Blattes (Anteil) …
    const fy = (y - paperBox.top) / paperBox.height;
    view.zoom = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
    placePoint(fx, fy, x, y);                          // … soll unter (x, y) bleiben
  }

  // Blatt so verschieben, dass seine Stelle (fx, fy) beim Tisch-Punkt (x, y) liegt
  function placePoint(fx, fy, x, y) {
    const width = fitWidth * view.zoom;
    const height = (width * sheet.height) / sheet.width;
    view.cx = fx + (desk.clientWidth / 2 - x) / width;
    view.cy = fy + (desk.clientHeight / 2 - y) / height;
    fitPaper(false);
  }

  // Zoom-Knöpfe: zur nächsten 25-%-Stufe (75 %, 100 %, 125 % …)
  function zoomStep(direction) {
    const steps = view.zoom / ZOOM_STEP;
    const next = direction > 0 ? Math.floor(steps + 0.01) + 1 : Math.ceil(steps - 0.01) - 1;
    zoomTo(next * ZOOM_STEP);
  }

  // Mausrad (und Zwei-Finger-Geste am Touchpad): zoomt dort, wo die Maus ist
  function onWheel(event) {
    event.preventDefault();   // Seite nicht scrollen
    if (gesture) return;
    const rect = desk.getBoundingClientRect();
    const delta = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY;   // manche Mäuse melden Zeilen statt Pixel
    zoomTo(view.zoom * Math.exp(-delta * 0.002), event.clientX - rect.left, event.clientY - rect.top);
  }

  // Zwei Finger auf dem Tisch: auseinander/zusammen = zoomen, gemeinsam ziehen = verschieben
  function onDeskTouchDown(event) {
    if (event.pointerType !== 'touch' || isPalm(event) || event.target.closest('#pen-menu, .ms-zoom')) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.size !== 2 || (gesture && gesture.pointerType !== 'touch')) return;   // der Stift zeichnet gerade → nicht zoomen
    if (gesture) cancelGesture();   // der erste Finger hat schon "gezeichnet" → war kein Strich
    for (const id of touches.keys()) {
      try { desk.setPointerCapture(id); } catch (error) { /* Finger schon weg */ }
    }
    const mid = pinchMiddle();
    pinch = {
      zoom: view.zoom,
      distance: pinchDistance(),
      fx: (mid.x - paperBox.left) / paperBox.width,   // diese Stelle des Blattes bleibt zwischen den Fingern
      fy: (mid.y - paperBox.top) / paperBox.height,
    };
  }

  function onDeskTouchMove(event) {
    if (!touches.has(event.pointerId)) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!pinch) return;
    const mid = pinchMiddle();
    view.zoom = clamp((pinch.zoom * pinchDistance()) / pinch.distance, ZOOM_MIN, ZOOM_MAX);
    placePoint(pinch.fx, pinch.fy, mid.x, mid.y);
  }

  function onDeskTouchUp(event) {
    touches.delete(event.pointerId);
    if (touches.size < 2) pinch = null;
  }

  // Mitte zwischen den beiden Fingern (in Tisch-Koordinaten) und ihr Abstand
  function pinchMiddle() {
    const [a, b] = [...touches.values()];
    const rect = desk.getBoundingClientRect();
    return { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
  }

  function pinchDistance() {
    const [a, b] = [...touches.values()];
    return Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
  }

  // Hochformat ↔ Querformat. Die Striche bleiben, wo sie sind –
  // was danach außerhalb des Blattes liegt, ist nur versteckt und kommt beim Zurückdrehen wieder.
  function toggleOrientation() {
    if (gesture) return;
    remember(snapshot());
    [sheet.width, sheet.height] = [sheet.height, sheet.width];
    changes++;
    view = { zoom: 1, cx: 0.5, cy: 0.5 };
    fitPaper(true);
  }

  function showOrientation() {
    const label = sheet.width > sheet.height ? 'Ins Hochformat drehen' : 'Ins Querformat drehen';
    orientationBtn.title = label;
    orientationBtn.setAttribute('aria-label', label);
  }

  // Canvas-Pixel = CSS-Größe × devicePixelRatio × OVERSAMPLE.
  // Das Canvas hat also bis zu doppelt so viele Pixel (je Richtung) wie der Bildschirm;
  // der Browser verkleinert es beim Anzeigen → Kanten werden besonders weich und sauber.
  // ponytail: stark hineingezoomt wird die Auflösung bei MAX_CANVAS_PIXELS gedeckelt (etwas weicher);
  // ganz scharf ginge nur mit einem Canvas, das bloß den sichtbaren Ausschnitt malt.
  function resizeCanvases() {
    const screenDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(screenDpr * OVERSAMPLE, Math.sqrt(MAX_CANVAS_PIXELS / (paperBox.width * paperBox.height)));
    grainPixel = Math.max(1, dpr / screenDpr);   // Körnung bleibt so grob wie bisher (1 Körnchen ≈ 1 Bildschirmpixel)
    const width = Math.round(paperBox.width * dpr);
    const height = Math.round(paperBox.height * dpr);
    for (const canvas of [baseCanvas, liveCanvas]) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    scale = width / sheet.width;
    // Ab jetzt zeichnen beide Canvas direkt in Blatt-Einheiten
    baseCtx.setTransform(scale, 0, 0, scale, 0, 0);
    liveCtx.setTransform(scale, 0, 0, scale, 0, 0);
    liveBox = null;
    clearCanvas(liveCtx);
    renderAll();
    renderFrame();
  }


  /* =========================================================
     2. Striche malen
     ---------------------------------------------------------
     Glättung: Jeder Punkt ist ein "Zugpunkt", die Linie läuft als
     Kurve durch die Mitten zwischen den Punkten → keine Ecken.
     Gemalt wird jeder Strich als EINE gefüllte Fläche (sein Umriss):
     links entlang hin, rechts entlang zurück, runde Enden. Dadurch
     gibt es keine Überlappungen, also auch keine dunkleren Stellen.
     ========================================================= */

  // Halbe Strichbreite an einem Punkt: Stiftdruck macht sie leicht dünner/dicker
  function radiusAt(stroke, point) {
    const pressureFactor = stroke.pressure ? 0.7 + 0.6 * point.p : 1;
    return (stroke.width / 2) * pressureFactor;
  }

  function midpoint(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: (a.r + b.r) / 2 };
  }

  // Kurvenstück i (i = 1 … Punkte-1): [Start, Zugpunkt, Ende]
  function curvePiece(pts, i) {
    const start = i === 1 ? pts[0] : midpoint(pts[i - 1], pts[i]);
    const end = i < pts.length - 1 ? midpoint(pts[i], pts[i + 1]) : pts[i];
    return [start, pts[i], end];
  }

  // Punkt auf einem Kurvenstück (t von 0 bis 1), inklusive halber Breite r
  function onCurve(s, c, e, t) {
    const a = (1 - t) * (1 - t);
    const b = 2 * t * (1 - t);
    const d = t * t;
    return { x: a * s.x + b * c.x + d * e.x, y: a * s.y + b * c.y + d * e.y, r: a * s.r + b * c.r + d * e.r };
  }

  // Einen Strich malen. extra = vorausgesagte Punkte (nur für die Anzeige).
  // Das Canvas muss schon auf Blatt-Einheiten skaliert sein (setTransform).
  function drawStroke(ctx, stroke, extra = null) {
    if (stroke.tool === 'schrift') {
      drawLetter(ctx, stroke);
      return;
    }
    const source = extra && extra.length ? stroke.points.concat(extra) : stroke.points;
    const pts = source.map((point) => ({ x: point.x, y: point.y, r: radiusAt(stroke, point) }));
    const unitScale = ctx.getTransform().a;   // Gerätepixel pro Blatt-Einheit auf diesem Canvas
    ctx.fillStyle = inkFor(ctx, stroke, unitScale);
    ctx.beginPath();
    if (pts.length === 1) addDisc(ctx, pts[0]);   // nur getippt → runder Punkt
    else addOutline(ctx, smoothSamples(pts, unitScale));
    ctx.fill();
  }

  // Geschriebener Buchstabe (js/handschrift.js): Umrisse füllen
  function drawLetter(ctx, letter) {
    ctx.fillStyle = letter.color;
    ctx.beginPath();
    for (const poly of letter.polys) {
      ctx.moveTo(poly[0], poly[1]);
      for (let i = 2; i < poly.length; i += 2) ctx.lineTo(poly[i], poly[i + 1]);
      ctx.closePath();
    }
    ctx.fill();
  }

  // Die geglättete Linie in kurze Stücke zerlegen (ca. alle 2 Gerätepixel ein Punkt)
  function smoothSamples(pts, unitScale) {
    const step = 2 / unitScale;
    const samples = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const [s, c, e] = curvePiece(pts, i);
      const length = Math.hypot(c.x - s.x, c.y - s.y) + Math.hypot(e.x - c.x, e.y - c.y);
      const count = Math.max(1, Math.ceil(length / step));
      for (let k = 1; k <= count; k++) samples.push(onCurve(s, c, e, k / count));
    }
    return samples;
  }

  // Umriss: an jedem Punkt um die halbe Breite nach links und rechts versetzen
  function addOutline(ctx, samples) {
    const count = samples.length;
    const normals = [];   // Querrichtung an jedem Punkt
    let nx = 0;
    let ny = 1;
    for (let i = 0; i < count; i++) {
      const a = samples[Math.max(0, i - 1)];
      const b = samples[Math.min(count - 1, i + 1)];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length > 1e-9) {
        nx = -(b.y - a.y) / length;
        ny = (b.x - a.x) / length;
      }
      normals.push({ x: nx, y: ny });
    }

    const s0 = samples[0];
    ctx.moveTo(s0.x + normals[0].x * s0.r, s0.y + normals[0].y * s0.r);
    for (let i = 1; i < count; i++) {          // linke Seite hin …
      const s = samples[i];
      ctx.lineTo(s.x + normals[i].x * s.r, s.y + normals[i].y * s.r);
    }
    for (let i = count - 1; i >= 0; i--) {     // … rechte Seite zurück
      const s = samples[i];
      ctx.lineTo(s.x - normals[i].x * s.r, s.y - normals[i].y * s.r);
    }
    ctx.closePath();

    // Runde Enden und runde Innenseiten bei engen Kurven
    addDisc(ctx, s0);
    addDisc(ctx, samples[count - 1]);
    for (let i = 1; i < count - 1; i++) {
      const a = samples[i - 1];
      const s = samples[i];
      const b = samples[i + 1];
      const ux = s.x - a.x;
      const uy = s.y - a.y;
      const vx = b.x - s.x;
      const vy = b.y - s.y;
      const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
      if (turn * s.r > 0.8 * Math.hypot(vx, vy) || turn > 0.6) addDisc(ctx, s);
    }
  }

  // Runder Punkt – gleicher Umlaufsinn wie der Umriss, damit beides zu einer Fläche verschmilzt
  function addDisc(ctx, p) {
    ctx.moveTo(p.x + p.r, p.y);
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2, true);
  }

  // Körnung für Bleistift und Farbstift: ein Muster mit leicht unterschiedlich
  // deckenden Pixeln, wie Stift auf Papier
  function grainTile(color, ink) {
    const key = color + ink.min + ink.max;
    if (grainTiles.has(key)) return grainTiles.get(key);
    const size = 128;
    const tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
    const tileCtx = tile.getContext('2d');
    const image = tileCtx.createImageData(size, size);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = r;
      image.data[i + 1] = g;
      image.data[i + 2] = b;
      image.data[i + 3] = 255 * (ink.min + Math.random() * (ink.max - ink.min));
    }
    tileCtx.putImageData(image, 0, 0);
    grainTiles.set(key, tile);
    return tile;
  }

  // Farbe oder Körnungs-Muster für einen Strich (Muster je Canvas und Größe zwischengespeichert)
  function inkFor(ctx, stroke, unitScale) {
    const ink = INK[stroke.tool];
    if (!ink) return stroke.color;   // Kugelschreiber: volle Farbe
    let saved = patterns.get(ctx);
    if (!saved || saved.scale !== unitScale) {
      saved = { scale: unitScale, cache: new Map() };   // neue Größe → neue Muster
      patterns.set(ctx, saved);
    }
    const key = stroke.color + stroke.tool;
    if (!saved.cache.has(key)) {
      const pattern = ctx.createPattern(grainTile(stroke.color, ink), 'repeat');
      // 1 Musterpixel = 1 Bildschirmpixel (auf dem großen Blatt-Canvas grainPixel Canvas-Pixel)
      const px = ctx === baseCtx || ctx === liveCtx ? grainPixel : 1;
      pattern.setTransform(new DOMMatrix([px / unitScale, 0, 0, px / unitScale, 0, 0]));
      saved.cache.set(key, pattern);
    }
    return saved.cache.get(key);
  }

  // Canvas leeren (oder mit einer Farbe füllen), unabhängig von der Skalierung
  function clearCanvas(ctx, color) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (color) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    } else {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }
    ctx.restore();
  }

  // Ein ganzes Blatt auf ein Canvas malen – auch für die Vorschau auf der Ordner-Seite.
  // Das Canvas muss schon auf Blatt-Einheiten skaliert sein.
  function paintSheet(ctx, someSheet) {
    clearCanvas(ctx, '#fff');
    for (const stroke of someSheet.strokes) drawStroke(ctx, stroke);
  }

  // Ganzes Blatt neu malen (nach dem Laden oder einer Größenänderung)
  function renderAll() {
    paintSheet(baseCtx, sheet);
  }

  // Nur einen Bereich des Blattes neu malen (schnell, z. B. beim Radieren)
  function renderRegion(box) {
    const x0 = Math.max(0, Math.floor(box.minX * scale));
    const y0 = Math.max(0, Math.floor(box.minY * scale));
    const x1 = Math.min(baseCanvas.width, Math.ceil(box.maxX * scale));
    const y1 = Math.min(baseCanvas.height, Math.ceil(box.maxY * scale));
    if (x1 <= x0 || y1 <= y0) return;
    const region = { minX: x0 / scale, minY: y0 / scale, maxX: x1 / scale, maxY: y1 / scale };

    baseCtx.save();
    baseCtx.setTransform(1, 0, 0, 1, 0, 0);
    baseCtx.beginPath();
    baseCtx.rect(x0, y0, x1 - x0, y1 - y0);
    baseCtx.clip();
    baseCtx.fillStyle = '#fff';
    baseCtx.fillRect(x0, y0, x1 - x0, y1 - y0);
    baseCtx.setTransform(scale, 0, 0, scale, 0, 0);
    for (const stroke of sheet.strokes) {
      if (boxesOverlap(stroke.box, region)) drawStroke(baseCtx, stroke);
    }
    baseCtx.restore();
  }

  // Ein Bild beim Zeichnen: Der laufende Strich (+ Vorhersage) liegt auf der
  // oberen Ebene und wird jedes Bild komplett neu gemalt – das ist schnell,
  // weil es nur eine einzige Fläche ist. Erst beim Absetzen kommt er aufs Blatt.
  // ponytail: bei extrem langen Strichen (Tausende Punkte) wird das teurer;
  // dann fertige Stücke vorab auf ein eigenes Zwischen-Canvas malen.
  // Geleert wird nur der Bereich, in dem zuletzt gemalt wurde – das spart bei der
  // hohen Auflösung viel Arbeit und hält das Zeichnen flüssig.
  function renderFrame() {
    if (liveBox) clearBox(liveCtx, liveBox);
    liveBox = null;
    if (!current || !current.points.length) return;
    drawStroke(liveCtx, current, predicted);
    liveBox = strokeBox({ ...current, points: current.points.concat(predicted) });
  }

  // Einen Bereich (in Blatt-Einheiten) eines Canvas leeren, auf ganze Pixel aufgerundet
  function clearBox(ctx, box) {
    const x0 = Math.floor(box.minX * scale) - 2;
    const y0 = Math.floor(box.minY * scale) - 2;
    const x1 = Math.ceil(box.maxX * scale) + 2;
    const y1 = Math.ceil(box.maxY * scale) + 2;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
    ctx.restore();
  }

  // Gemalt wird höchstens einmal pro Bildschirmbild (requestAnimationFrame)
  function requestFrame() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      if (dirtyBox) {
        renderRegion(dirtyBox);
        dirtyBox = null;
      }
      renderFrame();
    });
  }

  // Diesen Bereich beim nächsten Bild neu malen
  function markDirty(box) {
    dirtyBox = dirtyBox ? unionBox(dirtyBox, box) : { ...box };
    requestFrame();
  }

  // Rahmen um einen Strich (inklusive Strichbreite)
  function strokeBox(stroke) {
    if (stroke.tool === 'schrift') return stroke.box;   // Buchstaben bringen ihren Rahmen mit
    const pad = stroke.width * (stroke.pressure ? 0.65 : 0.5) + 1;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of stroke.points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }

  function boxesOverlap(a, b) {
    return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
  }

  function unionBox(a, b) {
    return {
      minX: Math.min(a.minX, b.minX),
      minY: Math.min(a.minY, b.minY),
      maxX: Math.max(a.maxX, b.maxX),
      maxY: Math.max(a.maxY, b.maxY),
    };
  }


  /* =========================================================
     3. Eingabe: Zeichnen
     ---------------------------------------------------------
     Handballen-Schutz: Sobald einmal ein Stift (z. B. Apple Pencil)
     benutzt wurde, zeichnet nur noch der Stift. Ohne Stift zeichnet
     ein einzelner Finger – sehr große Berührungen (Handballen) nicht.
     ========================================================= */

  function isPalm(event) {
    return event.pointerType === 'touch' && Math.max(event.width || 0, event.height || 0) > PALM_SIZE;
  }

  // Bildschirmposition eines Pointer-Events → Punkt in Blatt-Einheiten
  function toSheetPoint(event) {
    const unitsPerPixel = sheet.width / gesture.rect.width;
    return {
      x: (event.clientX - gesture.rect.left) * unitsPerPixel,
      y: (event.clientY - gesture.rect.top) * unitsPerPixel,
      p: event.pointerType === 'pen' ? clamp(event.pressure, 0, 1) : 0.5,
    };
  }

  function addPoint(event) {
    const point = snapToRuler(toSheetPoint(event));
    const last = current.points[current.points.length - 1];
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < pxToUnits(MIN_POINT_DISTANCE)) return;
    current.points.push(point);
  }

  function onPointerDown(event) {
    if (event.pointerType === 'pen' && !penUsed) {
      penUsed = true;   // ab jetzt zeichnet nur noch der Stift
      localStorage.setItem(PEN_USED_KEY, '1');
    }
    if (event.pointerType === 'touch' && (penUsed || isPalm(event) || pinch)) return;
    if (gesture) {
      // Der Stift kommt, während ein Finger "zeichnet" → das war der Handballen
      if (event.pointerType === 'pen' && gesture.pointerType === 'touch') cancelGesture();
      // Ganz schnell abgesetzt und wieder aufgesetzt: Manchmal kommt das "Absetzen" des
      // ersten Punktes zu spät oder gar nicht. Dann den ersten Strich jetzt fertig machen,
      // statt den neuen zu verwerfen → beide Punkte landen auf dem Blatt.
      else if (event.pointerType !== 'touch' && event.pointerId !== gesture.pointerId) endGesture();
      else return;
    }
    if (!ready || !activeTool || event.button !== 0) return;

    hideOptions();
    // Bewegungen kommen auch außerhalb des Blattes an. Bei ganz schnellen Tipps ist der
    // Stift manchmal schon wieder weg → das wirft einen Fehler. Den fangen wir ab,
    // sonst ginge der Punkt verloren.
    try { paper.setPointerCapture(event.pointerId); } catch (error) { /* Punkt trotzdem zeichnen */ }
    gesture = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      rect: paper.getBoundingClientRect(),
      tool: activeTool,
      edge: null,   // Linealkante, an der entlang gezeichnet wird
      before: snapshot(),       // so sah das Blatt vorher aus (für "Rückgängig")
      changesBefore: changes,
    };
    const point = toSheetPoint(event);

    if (activeTool === 'radierer') {
      gesture.last = point;
      eraseAlong(point, point);
      moveEraserCursor(event);
      return;
    }

    const pen = pens[activeTool];
    current = {
      tool: activeTool,
      color: pen.color,
      width: pxToUnits(PEN_SIZES[activeTool][pen.size]) * view.zoom,   // Dicke gilt bei 100 % – gezoomt wächst sie mit dem Blatt
      pressure: event.pointerType === 'pen',
      points: [],
    };
    gesture.edge = rulerEdgeNear(point);
    addPoint(event);
    requestFrame();
  }

  function onPointerMove(event) {
    moveEraserCursor(event);
    if (!gesture || event.pointerId !== gesture.pointerId) return;

    // Alle Zwischenpunkte seit dem letzten Event auswerten (nicht nur den letzten)
    const coalesced = event.getCoalescedEvents ? event.getCoalescedEvents() : [];
    const all = coalesced.length ? coalesced : [event];

    if (gesture.tool === 'radierer') {
      for (const e of all) {
        const point = toSheetPoint(e);
        eraseAlong(gesture.last, point);
        gesture.last = point;
      }
      return;
    }

    for (const e of all) addPoint(e);
    // Vorhersage, wohin der Stift gleich geht → wirkt verzögerungsfrei
    const future = event.getPredictedEvents ? event.getPredictedEvents() : [];
    predicted = future.map((e) => snapToRuler(toSheetPoint(e)));
    requestFrame();
  }

  function onPointerUp(event) {
    if (event.pointerType === 'touch') eraserCursor.hidden = true;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    endGesture();
  }

  // Berührung beenden: ein Strich kommt sofort aufs Blatt (nicht erst beim nächsten Bild)
  function endGesture() {
    const { tool, before, changesBefore } = gesture;
    gesture = null;
    if (tool !== 'radierer') finishStroke();
    if (changes !== changesBefore) remember(before);   // nur merken, wenn sich etwas geändert hat
  }

  // Strich aufs Blatt übertragen und merken, obere Ebene leeren
  function finishStroke() {
    const stroke = current;
    current = null;
    predicted = [];
    drawStroke(baseCtx, stroke);
    stroke.box = strokeBox(stroke);
    sheet.strokes.push(stroke);
    changes++;
    renderFrame();
  }

  // Laufende Berührung verwerfen (der Strich war noch nicht auf dem Blatt)
  function cancelGesture() {
    current = null;
    predicted = [];
    gesture = null;
    renderFrame();
  }

  // Kreis des normalen Radierers: zeigt, wo Maus, Stift oder Finger gerade ist
  function moveEraserCursor(event) {
    const isGesture = gesture && gesture.pointerId === event.pointerId;
    const show = activeTool === 'radierer' && eraser.mode === 'normal' && (event.pointerType !== 'touch' || isGesture);
    if (!show) {
      eraserCursor.hidden = true;
      return;
    }
    const rect = isGesture ? gesture.rect : paper.getBoundingClientRect();
    const size = ERASER_SIZES[eraser.size];
    eraserCursor.hidden = false;
    eraserCursor.style.width = size + 'px';
    eraserCursor.style.height = size + 'px';
    eraserCursor.style.transform =
      `translate(${event.clientX - rect.left - size / 2}px, ${event.clientY - rect.top - size / 2}px)`;
  }


  /* =========================================================
     4. Radierer
     ========================================================= */

  // Radierer von a nach b ziehen – in kleinen Schritten, damit auch
  // schnelle Bewegungen nichts überspringen
  function eraseAlong(a, b) {
    const radius = pxToUnits(eraser.mode === 'objekt' ? OBJECT_ERASER_RADIUS : ERASER_SIZES[eraser.size] / 2);
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (radius / 2)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const center = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (eraser.mode === 'objekt') eraseWholeStrokes(center, radius);
      else erasePartly(center, radius);
    }
  }

  function circleBox(center, radius) {
    return { minX: center.x - radius, minY: center.y - radius, maxX: center.x + radius, maxY: center.y + radius };
  }

  // Objektradierer: Jeder berührte Strich verschwindet ganz
  function eraseWholeStrokes(center, radius) {
    const area = circleBox(center, radius);
    const keep = [];
    for (const stroke of sheet.strokes) {
      if (boxesOverlap(stroke.box, area) && touchesStroke(stroke, center, radius)) markDirty(stroke.box);
      else keep.push(stroke);
    }
    if (keep.length !== sheet.strokes.length) {
      sheet.strokes = keep;
      changes++;
    }
  }

  function touchesStroke(stroke, center, radius) {
    if (stroke.tool === 'schrift') return touchesLetter(stroke, center, radius);
    const reach = radius + stroke.width / 2;
    const pts = stroke.points;
    if (pts.length === 1) return Math.hypot(pts[0].x - center.x, pts[0].y - center.y) <= reach;
    for (let i = 1; i < pts.length; i++) {
      if (distanceToSegment(center, pts[i - 1], pts[i]) <= reach) return true;
    }
    return false;
  }

  // Berührt der Kreis einen geschriebenen Buchstaben? (Rand nah genug oder Mitte im Buchstaben)
  function touchesLetter(letter, center, reach) {
    const b = letter.box;
    const dx = Math.max(b.minX - center.x, 0, center.x - b.maxX);
    const dy = Math.max(b.minY - center.y, 0, center.y - b.maxY);
    if (dx * dx + dy * dy > reach * reach) return false;   // weit weg
    let inside = false;
    for (const poly of letter.polys) {
      for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
        const a = { x: poly[j], y: poly[j + 1] };
        const c = { x: poly[i], y: poly[i + 1] };
        if (distanceToSegment(center, a, c) <= reach) return true;
        if ((a.y > center.y) !== (c.y > center.y) && center.x < ((c.x - a.x) * (center.y - a.y)) / (c.y - a.y) + a.x) inside = !inside;
      }
    }
    return inside;
  }

  function distanceToSegment(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq, 0, 1) : 0;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  // Normaler Radierer: Nur was im Kreis liegt, wird gelöscht.
  // Getroffene Striche werden an den Kreisrändern in Teilstücke zerschnitten.
  function erasePartly(center, radius) {
    const area = circleBox(center, radius);
    const result = [];
    let changed = false;
    for (const stroke of sheet.strokes) {
      const pieces = boxesOverlap(stroke.box, area) ? cutStroke(stroke, center, radius + (stroke.width || 0) / 2) : null;
      if (!pieces) {
        result.push(stroke);
        continue;
      }
      changed = true;
      markDirty(stroke.box);
      for (const points of pieces) {
        const piece = { ...stroke, points };   // gleiche Farbe, Dicke und Stiftart
        piece.box = strokeBox(piece);
        result.push(piece);
      }
    }
    if (changed) {
      sheet.strokes = result;
      changes++;
    }
  }

  // Strich an einem Kreis zerschneiden. Ergebnis: Liste der übrigen Teilstücke
  // (jeweils eine Punkteliste) – oder null, wenn der Kreis den Strich nicht berührt.
  function cutStroke(stroke, center, reach) {
    if (stroke.tool === 'schrift') return touchesLetter(stroke, center, reach) ? [] : null;   // Buchstabe ganz weg
    const pts = stroke.points;
    const inside = (p) => (p.x - center.x) ** 2 + (p.y - center.y) ** 2 < reach * reach;
    if (pts.length === 1) return inside(pts[0]) ? [] : null;

    const pieces = [];
    let piece = inside(pts[0]) ? null : [pts[0]];   // aktuelles Teilstück (null = gerade im Kreis)
    let touched = !piece;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const hit = segmentInCircle(a, b, center, reach);
      if (!hit) {
        if (piece) piece.push(b);
        else piece = [a, b];
        continue;
      }
      touched = true;
      if (piece) {                                          // Strich läuft in den Kreis hinein
        if (hit[0] > 0) piece.push(lerpPoint(a, b, hit[0]));
        pieces.push(piece);
        piece = null;
      }
      if (hit[1] < 1) piece = [lerpPoint(a, b, hit[1]), b];  // … und wieder heraus
    }
    if (piece) pieces.push(piece);
    if (!touched) return null;
    return pieces.filter((points) => points.length > 1 && pathLength(points) > 0.3);
  }

  // In welchem Abschnitt [t1, t2] (0 … 1) liegt die Strecke a→b im Kreis? null = gar nicht
  function segmentInCircle(a, b, center, r) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const fx = a.x - center.x;
    const fy = a.y - center.y;
    const A = dx * dx + dy * dy;
    const C = fx * fx + fy * fy - r * r;
    if (A === 0) return C < 0 ? [0, 1] : null;
    const B = 2 * (fx * dx + fy * dy);
    const disc = B * B - 4 * A * C;
    if (disc <= 0) return null;
    const root = Math.sqrt(disc);
    const t1 = (-B - root) / (2 * A);
    const t2 = (-B + root) / (2 * A);
    if (t2 <= 0 || t1 >= 1) return null;
    return [Math.max(t1, 0), Math.min(t2, 1)];
  }

  function lerpPoint(a, b, t) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, p: a.p + (b.p - a.p) * t };
  }

  function pathLength(points) {
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return length;
  }


  /* =========================================================
     5. Lineal
     ========================================================= */

  function rulerSize() {   // in CSS-Pixeln
    const length = 0.8 * Math.min(paperBox.width, paperBox.height);
    return { length, thickness: clamp(length * 0.11, 40, 58) };
  }

  function placeRuler() {
    rulerEl.hidden = !ruler.visible;
    if (!ruler.visible || !paperBox) return;
    const { length, thickness } = rulerSize();
    const cx = ruler.fx * paperBox.width;
    const cy = ruler.fy * paperBox.height;
    rulerEl.style.width = length + 'px';
    rulerEl.style.height = thickness + 'px';
    rulerEl.style.transform = `translate(${cx - length / 2}px, ${cy - thickness / 2}px) rotate(${ruler.angle}deg)`;
    $('ms-ruler-angle').textContent = Math.round(Math.abs(ruler.angle)) + '°';
  }

  // Beginnt ein Strich nahe an einer Linealkante? Dann diese Kante merken.
  function rulerEdgeNear(point) {
    if (!ruler.visible) return null;
    const { length, thickness } = rulerSize();
    const angle = (ruler.angle * Math.PI) / 180;
    const u = { x: Math.cos(angle), y: Math.sin(angle) };   // entlang des Lineals
    const n = { x: -u.y, y: u.x };                           // quer dazu
    const center = { x: ruler.fx * sheet.width, y: ruler.fy * sheet.height };
    const along = (point.x - center.x) * u.x + (point.y - center.y) * u.y;
    const across = (point.x - center.x) * n.x + (point.y - center.y) * n.y;
    const half = pxToUnits(thickness) / 2;
    if (Math.abs(along) > pxToUnits(length) / 2) return null;                   // neben dem Lineal
    if (Math.abs(across) - half > pxToUnits(RULER_SNAP_DISTANCE)) return null;  // zu weit weg
    const side = across < 0 ? -1 : 1;
    return { center, u, n, offset: side * (half + current.width / 2) };
  }

  // Punkt genau auf die Linealkante schieben → der Strich wird gerade
  function snapToRuler(point) {
    const edge = gesture && gesture.edge;
    if (!edge) return point;
    const along = (point.x - edge.center.x) * edge.u.x + (point.y - edge.center.y) * edge.u.y;
    return {
      x: edge.center.x + edge.u.x * along + edge.n.x * edge.offset,
      y: edge.center.y + edge.u.y * along + edge.n.y * edge.offset,
      p: point.p,
    };
  }

  // Winkel auf -90° … 90° bringen (das Lineal sieht gedreht um 180° gleich aus)
  // und in der Nähe von 0°, 45° und 90° leicht einrasten lassen
  function niceAngle(angle) {
    let a = ((((angle + 90) % 180) + 180) % 180) - 90;
    for (const target of [-90, -45, 0, 45, 90]) {
      if (Math.abs(a - target) < 3) a = target;
    }
    return a === -90 ? 90 : a;
  }

  function onRulerDown(event) {
    // Mit dem Stift (z. B. Apple Pencil) wird am Lineal entlang gezeichnet statt geschoben
    if (event.pointerType === 'pen' && pens[activeTool]) return;
    event.stopPropagation();
    if (isPalm(event)) return;
    rulerEl.setPointerCapture(event.pointerId);
    if (rulerPointers.size === 0) rulerGesture = { rect: paper.getBoundingClientRect() };
    rulerPointers.set(event.pointerId, rulerPointerPos(event));
    beginRulerGesture();
  }

  function onRulerMove(event) {
    if (!rulerPointers.has(event.pointerId)) return;
    event.stopPropagation();
    rulerPointers.set(event.pointerId, rulerPointerPos(event));
    updateRulerGesture();
  }

  function onRulerUp(event) {
    if (!rulerPointers.delete(event.pointerId)) return;
    event.stopPropagation();
    beginRulerGesture();   // mit den übrigen Fingern nahtlos weitermachen
  }

  function rulerPointerPos(event) {
    return { x: event.clientX - rulerGesture.rect.left, y: event.clientY - rulerGesture.rect.top };
  }

  // Ausgangslage merken: 1 Finger in der Mitte = verschieben, an einem Ende = drehen,
  // 2 Finger = verschieben und drehen
  function beginRulerGesture() {
    const pts = [...rulerPointers.values()];
    if (pts.length === 0) return;
    const center = { x: ruler.fx * paperBox.width, y: ruler.fy * paperBox.height };
    Object.assign(rulerGesture, { angle: ruler.angle, center, pts: pts.map((p) => ({ ...p })) });
    if (pts.length === 1) {
      const a = (ruler.angle * Math.PI) / 180;
      const along = (pts[0].x - center.x) * Math.cos(a) + (pts[0].y - center.y) * Math.sin(a);
      rulerGesture.mode = Math.abs(along) > rulerSize().length * 0.3 ? 'rotate' : 'move';
    } else {
      rulerGesture.mode = 'twist';
    }
  }

  function updateRulerGesture() {
    const start = rulerGesture;
    const pts = [...rulerPointers.values()];
    const turn = (to, from) => Math.atan2(Math.sin(to - from), Math.cos(to - from));   // Winkelunterschied
    let center = start.center;
    let angle = start.angle;

    if (start.mode === 'move') {
      center = { x: start.center.x + pts[0].x - start.pts[0].x, y: start.center.y + pts[0].y - start.pts[0].y };
    } else if (start.mode === 'rotate') {
      const c = start.center;
      const delta = turn(Math.atan2(pts[0].y - c.y, pts[0].x - c.x), Math.atan2(start.pts[0].y - c.y, start.pts[0].x - c.x));
      angle = start.angle + (delta * 180) / Math.PI;
    } else {
      const [p0, p1] = start.pts;
      const [q0, q1] = pts;
      const delta = turn(Math.atan2(q1.y - q0.y, q1.x - q0.x), Math.atan2(p1.y - p0.y, p1.x - p0.x));
      const startMid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
      const mid = { x: (q0.x + q1.x) / 2, y: (q0.y + q1.y) / 2 };
      const vx = start.center.x - startMid.x;
      const vy = start.center.y - startMid.y;
      center = {   // Lineal dreht sich um die Mitte zwischen den Fingern
        x: mid.x + vx * Math.cos(delta) - vy * Math.sin(delta),
        y: mid.y + vx * Math.sin(delta) + vy * Math.cos(delta),
      };
      angle = start.angle + (delta * 180) / Math.PI;
    }

    ruler.angle = niceAngle(angle);
    ruler.fx = clamp(center.x / paperBox.width, 0, 1);
    ruler.fy = clamp(center.y / paperBox.height, 0, 1);
    placeRuler();
  }


  /* =========================================================
     6. Stift-Menü
     ========================================================= */

  function loadMenuPos() {
    try {
      const pos = JSON.parse(localStorage.getItem(MENU_POS_KEY));
      if (pos && Number.isFinite(pos.fx) && Number.isFinite(pos.fy)) return pos;
    } catch {
      // ungültig → Standardplatz
    }
    return { fx: 0.06, fy: 0.95 };   // unten links auf dem Blatt
  }

  // Kreis auf das Blatt setzen (bleibt immer ganz auf dem sichtbaren Teil des Blattes)
  function placeMenu() {
    if (!paperBox) return;
    const r = MENU_CIRCLE / 2;
    const minX = Math.max(paperBox.left, 0) + r;
    const maxX = Math.min(paperBox.left + paperBox.width, desk.clientWidth) - r;
    const minY = Math.max(paperBox.top, 0) + r;
    const maxY = Math.min(paperBox.top + paperBox.height, desk.clientHeight) - r;
    const x = clamp(paperBox.left + menuPos.fx * paperBox.width, minX, maxX);
    const y = clamp(paperBox.top + menuPos.fy * paperBox.height, minY, maxY);
    menuEl.style.transform = `translate(${x - r}px, ${y - r}px)`;
    // Reicht der Platz rechts nicht, fährt die Reihe ausnahmsweise nach links aus
    menuEl.classList.toggle('opens-left', x + r + 8 + toolsEl.offsetWidth > desk.clientWidth - 6);
    menuEl.classList.toggle('options-above', y > desk.clientHeight / 2);
  }

  function toggleMenu() {
    const open = !menuEl.classList.contains('is-open');
    menuEl.classList.toggle('is-open', open);
    circleEl.setAttribute('aria-expanded', open);
    toolsEl.inert = !open;   // eingeklappt: Werkzeuge auch per Tastatur nicht erreichbar
    if (!open) hideOptions();
  }

  // Kreis ziehen: verschiebt das Menü; nur kurz antippen: auf-/zuklappen
  function onCircleDown(event) {
    if (event.button !== 0) return;
    ignoreCircleClick = false;
    circleEl.setPointerCapture(event.pointerId);
    menuDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, start: { ...menuPos }, moved: false };
  }

  function onCircleMove(event) {
    if (!menuDrag || event.pointerId !== menuDrag.pointerId) return;
    const dx = event.clientX - menuDrag.x;
    const dy = event.clientY - menuDrag.y;
    if (!menuDrag.moved && Math.hypot(dx, dy) < 5) return;
    menuDrag.moved = true;
    const rx = MENU_CIRCLE / 2 / paperBox.width;
    const ry = MENU_CIRCLE / 2 / paperBox.height;
    menuPos = {
      fx: clamp(menuDrag.start.fx + dx / paperBox.width, rx, 1 - rx),
      fy: clamp(menuDrag.start.fy + dy / paperBox.height, ry, 1 - ry),
    };
    placeMenu();
  }

  function onCircleUp(event) {
    if (!menuDrag || event.pointerId !== menuDrag.pointerId) return;
    if (menuDrag.moved) {
      ignoreCircleClick = true;   // nach dem Ziehen nicht auf-/zuklappen
      localStorage.setItem(MENU_POS_KEY, JSON.stringify(menuPos));
    }
    menuDrag = null;
  }

  // Werkzeug antippen: auswählen und Einstellungen zeigen.
  // Nochmal antippen: Einstellungen ein-/ausblenden. Lineal: ein-/ausschalten.
  function onToolClick(tool) {
    if (tool === 'lineal') {
      ruler.visible = !ruler.visible;
      placeRuler();
    } else if (tool === activeTool) {
      if (optionsEl.hidden) showOptions();
      else hideOptions();
    } else {
      activeTool = tool;
      showOptions();
    }
    updateMenu();
  }

  function showOptions() {
    optionsEl.hidden = false;
    placeMenu();
  }

  function hideOptions() {
    optionsEl.hidden = true;
  }

  // Knöpfe für Farben, Dicken und Radierer-Arten einmal anlegen
  function buildOptions() {
    const addButton = (row, className, label, onClick) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => {
        onClick();
        updateMenu();
      });
      row.append(button);
      return button;
    };

    for (const color of COLORS) {
      const button = addButton(optColors, 'swatch', color.name, () => (pens[activeTool].color = color.value));
      button.dataset.color = color.value;
      button.style.setProperty('--swatch', color.value);
    }

    [5, 7, 10, 13, 17].forEach((dot, index) => {
      const button = addButton(optSizes, 'size-btn', `Dicke ${index + 1}`, () => {
        if (activeTool === 'radierer') eraser.size = index;
        else pens[activeTool].size = index;
      });
      button.dataset.size = index;
      button.innerHTML = `<span style="--dot:${dot}px"></span>`;
    });

    for (const [mode, label] of [['normal', 'Normaler Radierer'], ['objekt', 'Objektradierer']]) {
      const button = addButton(optModes, 'mode-btn', label, () => (eraser.mode = mode));
      button.dataset.mode = mode;
      button.textContent = label;
    }
  }

  // Menü an den aktuellen Zustand anpassen
  function updateMenu() {
    const pen = pens[activeTool];
    const isEraser = activeTool === 'radierer';

    for (const button of toolsEl.querySelectorAll('.tool-btn')) {
      const tool = button.dataset.tool;
      button.classList.toggle('is-active', tool === 'lineal' ? ruler.visible : tool === activeTool);
      if (pens[tool]) button.style.setProperty('--tip', pens[tool].color);
    }

    // Der Kreis zeigt das gewählte Werkzeug
    const activeButton = activeTool && toolsEl.querySelector(`[data-tool="${activeTool}"]`);
    circleEl.innerHTML = activeButton ? activeButton.innerHTML : idleIcon;
    circleEl.classList.toggle('is-idle', !activeTool);
    circleEl.style.setProperty('--tip', pen ? pen.color : '');

    // Einstellungen: Stifte → Farbe + Dicke, Radierer → Art (+ Größe beim normalen)
    optColors.hidden = !pen;
    optModes.hidden = !isEraser;
    optSizes.hidden = !(pen || (isEraser && eraser.mode === 'normal'));
    const size = pen ? pen.size : eraser.size;
    for (const b of optColors.children) b.classList.toggle('is-selected', Boolean(pen) && b.dataset.color === pen.color);
    for (const b of optSizes.children) b.classList.toggle('is-selected', Number(b.dataset.size) === size);
    for (const b of optModes.children) b.classList.toggle('is-selected', b.dataset.mode === eraser.mode);

    // Mauszeiger auf dem Blatt
    paper.classList.toggle('cursor-pen', Boolean(pen));
    paper.classList.toggle('cursor-eraser', isEraser && eraser.mode === 'normal');
    if (!(isEraser && eraser.mode === 'normal')) eraserCursor.hidden = true;
  }


  /* =========================================================
     7. Rückgängig / Wiederherstellen
     ---------------------------------------------------------
     Vor jeder Änderung (Strich, Radieren, Drehen) wird der alte
     Zustand gemerkt. Das ist billig: Striche werden nie verändert,
     sondern nur ersetzt – gemerkt wird also nur die Liste.
     ========================================================= */

  function snapshot() {
    return { strokes: sheet.strokes.slice(), width: sheet.width, height: sheet.height };
  }

  // Einen früheren Zustand merken; neue Änderung → "Wiederherstellen" ist nicht mehr möglich
  function remember(state) {
    undoStack.push(state);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
    updateHistoryButtons();
  }

  function undo() {
    if (gesture || !undoStack.length) return;
    redoStack.push(snapshot());
    restore(undoStack.pop());
  }

  function redo() {
    if (gesture || !redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
  }

  function restore(state) {
    const turned = state.width !== sheet.width;
    sheet.strokes = state.strokes;
    sheet.width = state.width;
    sheet.height = state.height;
    changes++;
    if (turned) {
      view = { zoom: 1, cx: 0.5, cy: 0.5 };
      fitPaper(true);   // Format hat sich geändert → Blatt neu einpassen (malt alles neu)
    } else {
      renderAll();
    }
    updateHistoryButtons();
  }

  // Pfeile ausgrauen, wenn es nichts zum Rückgängigmachen/Wiederherstellen gibt
  function updateHistoryButtons() {
    undoBtn.disabled = !undoStack.length;
    redoBtn.disabled = !redoStack.length;
  }

  function clearHistory() {
    undoStack = [];
    redoStack = [];
    updateHistoryButtons();
  }


  /* =========================================================
     8. Speichern (IndexedDB über js/gemeinsam.js)
     ---------------------------------------------------------
     Der Inhalt kommt in den Speicher 'blaetter', Name und Ort in
     'eintraege' (das ist der Eintrag im Ordnerbaum).
     ========================================================= */

  const isDirty = () => changes !== savedChanges;

  function showTitle() {
    titleEl.textContent = info.name || 'Unbenannt';
  }

  // Klick auf den Namen oben links: Blatt benennen bzw. umbenennen.
  // Ist das Blatt schon gespeichert, ändert sich der Name sofort auch im Ordner.
  async function renameSheet() {
    if (gesture) return;
    const name = await Namensfenster.ask({
      title: 'Blatt benennen', placeholder: 'Name des Blattes', confirm: 'Übernehmen', value: info.name,
    });
    if (!name || name === info.name) return;
    info.name = name;
    showTitle();
    try {
      const existing = await Datenbank.get('eintraege', sheet.id);
      if (existing) await Datenbank.put([['eintraege', { ...existing, name }]]);
      else changes++;   // noch nie gespeichert → der Name kommt beim nächsten Speichern mit
    } catch (error) {
      alert('Umbenennen hat leider nicht geklappt.\n' + error);
    }
  }

  // Die Ordner-Seite hat ein Blatt umbenannt – ist es hier offen, den Namen übernehmen
  function sheetRenamed(id, name) {
    if (!sheet || sheet.id !== id) return;
    info.name = name;
    showTitle();
  }

  // Die Ordner-Seite hat Blätter gelöscht – ist eins davon hier offen, mit einem leeren Blatt weitermachen
  function sheetsDeleted(ids) {
    if (series) {   // gelöschte Blätter aus der Reihe nehmen
      const openId = series.ids[series.index];
      series.ids = series.ids.filter((id) => !ids.has(id));
      series.index = Math.max(0, series.ids.indexOf(openId));
      if (!series.ids.length) series = null;
      updatePager();
    }
    if (!sheet || !ids.has(sheet.id)) return;
    series = null;
    updatePager();
    useSheet(newSheet(), { name: '', parentId: null });
  }

  // "Speichern" = schnelles Zwischenspeichern: kein Fenster, keine Fragen.
  // Am bisherigen Ort; ein neues Blatt heißt "Unbenannt" und landet auf der obersten Ebene.
  async function save() {
    if (gesture) return false;
    if (!info.name) {
      info.name = 'Unbenannt';
      showTitle();
    }
    return store();
  }

  // "Speichern unter": erst Name (vorausgefüllt), dann auf der Ordner-Seite
  // einen Ordner aussuchen (wie im Explorer)
  async function saveAs() {
    if (gesture) return;
    const name = await Namensfenster.ask({
      title: 'Speichern unter', placeholder: 'Name des Blattes', confirm: 'Weiter', value: info.name,
    });
    if (!name) return;
    const choice = await Ordner.chooseFolder();   // null = abgebrochen
    if (!choice) return;
    info.name = name;   // erst jetzt übernehmen – bei "Abbrechen" bleibt alles beim Alten
    showTitle();
    try {
      // Schon gespeichert? Dann wie im Explorer eine Kopie am neuen Ort,
      // an der ab jetzt weitergearbeitet wird. Das Original bleibt, wo es ist.
      if (await Datenbank.get('eintraege', sheet.id)) sheet = { ...sheet, id: Datenbank.newId() };
    } catch (error) {
      alert('Speichern hat leider nicht geklappt.\n' + error);
      return;
    }
    info.parentId = choice.parentId;
    changes++;
    await store();
  }

  // Blatt in die Datenbank schreiben: Inhalt + Eintrag im Ordnerbaum (alles oder nichts)
  async function store() {
    const savingChanges = changes;
    try {
      const existing = await Datenbank.get('eintraege', sheet.id);
      // Wurde der Ordner des Blattes inzwischen gelöscht? Dann auf die oberste Ebene
      if (!existing && info.parentId && !(await Datenbank.get('eintraege', info.parentId))) info.parentId = null;
      const entry = existing
        ? { ...existing, name: info.name }   // Ort und Position bleiben, wie sie in der Datenbank stehen
        : { id: sheet.id, kind: 'sheet', name: info.name, parentId: info.parentId, order: await nextOrder(info.parentId) };
      await Datenbank.put([['blaetter', sheet], ['eintraege', entry]]);
    } catch (error) {
      alert('Speichern hat leider nicht geklappt.\n' + error);
      return false;
    }
    savedChanges = savingChanges;
    localStorage.setItem(LAST_SHEET_KEY, sheet.id);
    saveBtn.textContent = 'Gespeichert ✓';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => (saveBtn.textContent = 'Speichern'), 1400);
    return true;
  }

  // Neue Blätter kommen ans Ende ihres Ordners
  async function nextOrder(parentId) {
    const entries = await Datenbank.getAll('eintraege');
    return entries.filter((e) => e.parentId === parentId).reduce((max, e) => Math.max(max, e.order + 1), 0);
  }

  // Ungespeicherte Änderungen nicht verlieren: das aktuelle Blatt vorher speichern
  async function keepChanges() {
    if (!isDirty()) return true;
    if (!info.name) info.name = 'Unbenannt';
    return store();
  }

  // Ein Blatt in der Mitschrift anzeigen
  function useSheet(content, sheetInfo) {
    sheet = content;
    info = sheetInfo;
    changes = 0;
    savedChanges = 0;
    clearHistory();   // jedes Blatt hat seine eigene Geschichte
    for (const stroke of sheet.strokes) if (!stroke.box) stroke.box = strokeBox(stroke);
    localStorage.setItem(LAST_SHEET_KEY, sheet.id);
    view = { zoom: 1, cx: 0.5, cy: 0.5 };   // jedes Blatt startet bei 100 %
    showTitle();
    fitPaper(true);
  }

  // Ein gespeichertes Blatt aus der Datenbank holen und anzeigen
  async function loadSheet(id) {
    const [content, entry] = await Promise.all([Datenbank.get('blaetter', id), Datenbank.get('eintraege', id)]);
    if (!content) return false;
    useSheet(content, { name: entry ? entry.name : '', parentId: entry ? entry.parentId : null });
    return true;
  }

  // "Neues Blatt": erst benennen, dann ein leeres Blatt – das bisherige bleibt gespeichert
  async function startNewSheet() {
    if (gesture) return;
    const name = await Namensfenster.ask({ title: 'Neues Blatt', placeholder: 'Name des Blattes', confirm: 'Anlegen' });
    if (!name || !(await keepChanges())) return;
    endSeries();
    useSheet(newSheet(), { name, parentId: null });
  }

  // Beim Start: die Mitschrift öffnen, auf der man zuletzt war
  async function openLastSheet() {
    const id = localStorage.getItem(LAST_SHEET_KEY);
    try {
      if (id) await loadSheet(id);
    } catch (error) {
      console.warn('Mitschrift konnte nicht geladen werden:', error);
    }
    ready = true;
    showTitle();
    fitPaper(true);
  }

  // Für "In Mitschrift bearbeiten" auf der Ordner-Seite: genau dieses Blatt öffnen
  async function openSheet(id) {
    ensureStarted();
    await loading;                       // erst das zuletzt benutzte Blatt fertig laden
    endSeries();                         // einzelnes Blatt aus dem Ordner → keine Reihe mehr
    if (sheet.id === id) return true;    // ist schon offen – ungespeicherte Änderungen bleiben
    if (!(await keepChanges())) return false;
    try {
      if (await loadSheet(id)) return true;
      alert('Dieses Blatt wurde nicht gefunden.');
    } catch (error) {
      alert('Das Blatt konnte nicht geöffnet werden.\n' + error);
    }
    return false;
  }


  /* =========================================================
     9. Blätter-Reihe
     ---------------------------------------------------------
     Der Kalender öffnet mehrere Blätter auf einmal (openSeries).
     Unten erscheint "‹ 2 / 5 ›". Blättern geht mit den Pfeilen oder
     per Wischen nach links/rechts. Gewischt wird
       - auf dem grauen Tisch neben dem Blatt: immer,
       - auf dem Blatt: nur, wenn dort gerade nicht gezeichnet wird
         (kein Werkzeug gewählt, oder Finger, wenn der Stift zeichnet).
     Vor dem Blättern wird das aktuelle Blatt gespeichert.
     ========================================================= */

  const SWIPE_START = 12;      // ab so vielen Pixeln seitlich wird gewischt
  const SWIPE_DISTANCE = 0.2;  // so weit (Anteil der Tischbreite) muss man wischen …
  const SWIPE_FLICK_MS = 300;  // … oder so schnell

  // Mehrere Blätter als Reihe öffnen, angefangen bei ids[start]
  async function openSeries(ids, start = 0) {
    ensureStarted();
    await loading;
    if (!(await keepChanges())) return false;
    for (let i = start; i < ids.length; i++) {
      try {
        if (await loadSheet(ids[i])) {
          series = { ids: [...ids], index: i };
          updatePager();
          return true;
        }
      } catch (error) {
        console.warn('Blatt konnte nicht geladen werden:', error);
      }
    }
    alert('Die Mitschriften wurden nicht gefunden.');
    return false;
  }

  function endSeries() {
    series = null;
    updatePager();
  }

  function updatePager() {
    pagerEl.hidden = !series || series.ids.length < 2;
    if (!series) return;
    $('ms-pager-text').textContent = `${series.index + 1} / ${series.ids.length}`;
    $('ms-prev').disabled = series.index === 0;
    $('ms-next').disabled = series.index === series.ids.length - 1;
  }

  // Zum Blatt Nummer 'index' der Reihe blättern: altes Blatt gleitet hinaus, neues herein
  async function goTo(index) {
    if (!series || seriesBusy || gesture || index < 0 || index >= series.ids.length || index === series.index) {
      springBack();
      return;
    }
    seriesBusy = true;
    const dir = index > series.index ? 1 : -1;   // 1 = weiter (altes Blatt geht nach links hinaus)
    const distance = desk.clientWidth * 0.6;
    const from = paper.style.translate || '0px 0px';
    paper.style.translate = '';
    const out = paper.animate(
      [{ translate: from, opacity: 1 }, { translate: `${-dir * distance}px 0px`, opacity: 0 }],
      { duration: 180, easing: 'ease-in', fill: 'forwards' },
    );
    const [, saved] = await Promise.all([out.finished, keepChanges()]);

    let loaded = false;
    if (saved) {
      try {
        loaded = await loadSheet(series.ids[index]);
      } catch (error) {
        console.warn('Blatt konnte nicht geladen werden:', error);
      }
    }
    if (loaded) {
      series.index = index;
    } else if (saved) {
      series.ids.splice(index, 1);   // gibt es nicht mehr → aus der Reihe nehmen
      if (index < series.index) series.index--;
    }
    out.cancel();
    paper.animate(
      [{ translate: `${(loaded ? dir : -dir) * distance}px 0px`, opacity: 0 }, { translate: '0px 0px', opacity: 1 }],
      { duration: 240, easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)' },
    );
    updatePager();
    seriesBusy = false;
  }

  // Blatt sanft zurück in die Mitte (Wischen war zu kurz)
  function springBack() {
    const from = paper.style.translate;
    if (!from) return;
    paper.style.translate = '';
    paper.animate([{ translate: from }, { translate: '0px 0px' }], { duration: 200, easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)' });
  }

  // Läuft nach dem Zeichnen-Handler: Hat der nichts angefangen, darf gewischt werden
  function onSwipeDown(event) {
    if (!series || series.ids.length < 2 || seriesBusy || gesture || swipe || pinch || touches.size > 1) return;
    if (event.button !== 0 || event.target.closest('#pen-menu, .ms-zoom, #ms-pager, .ruler')) return;
    swipe = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, dx: 0, active: false, time: performance.now() };
  }

  function onSwipeMove(event) {
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    if (gesture || pinch || touches.size > 1) {   // doch gezeichnet oder gezoomt → kein Wischen
      cancelSwipe();
      return;
    }
    const dx = event.clientX - swipe.startX;
    const dy = event.clientY - swipe.startY;
    if (!swipe.active) {
      if (Math.abs(dx) < SWIPE_START) return;
      if (Math.abs(dy) > Math.abs(dx)) {   // eher nach oben/unten → kein Blättern
        swipe = null;
        return;
      }
      swipe.active = true;
      try { desk.setPointerCapture(event.pointerId); } catch (error) { /* Finger schon weg */ }
    }
    // Am ersten/letzten Blatt geht es nicht weiter → nur leicht nachgeben
    const blocked = (dx > 0 && series.index === 0) || (dx < 0 && series.index === series.ids.length - 1);
    swipe.dx = blocked ? dx / 4 : dx;
    paper.style.translate = `${swipe.dx}px 0px`;
  }

  function onSwipeUp(event) {
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const { dx, active, time } = swipe;
    swipe = null;
    if (!active) return;
    const far = Math.abs(dx) > desk.clientWidth * SWIPE_DISTANCE;
    const flick = Math.abs(dx) > 40 && performance.now() - time < SWIPE_FLICK_MS;
    if (far || flick) goTo(series.index + (dx < 0 ? 1 : -1));
    else springBack();
  }

  function cancelSwipe() {
    swipe = null;
    springBack();
  }


  /* =========================================================
    10. Start
     ========================================================= */

  function start() {
    sheet = newSheet();   // leeres Blatt, bis das zuletzt benutzte geladen ist
    idleIcon = circleEl.innerHTML;
    buildOptions();
    updateMenu();
    toolsEl.inert = true;

    // Zeichnen
    paper.addEventListener('pointerdown', onPointerDown);
    paper.addEventListener('pointermove', onPointerMove);
    paper.addEventListener('pointerup', onPointerUp);
    paper.addEventListener('pointercancel', onPointerUp);
    paper.addEventListener('lostpointercapture', onPointerUp);   // falls das "Absetzen" verloren geht
    // Safari (iPad) wartet bei schnellen Tipps sonst auf einen möglichen Doppeltipp und
    // verschluckt dabei den zweiten Punkt. preventDefault schaltet diese Erkennung ab.
    paper.addEventListener('touchstart', (event) => {
      if (event.target.tagName === 'CANVAS') event.preventDefault();
    }, { passive: false });
    paper.addEventListener('dblclick', (event) => event.preventDefault());
    paper.addEventListener('pointerleave', () => {
      if (!gesture) eraserCursor.hidden = true;
    });
    paper.addEventListener('contextmenu', (event) => event.preventDefault());

    // Lineal
    rulerEl.addEventListener('pointerdown', onRulerDown);
    rulerEl.addEventListener('pointermove', onRulerMove);
    rulerEl.addEventListener('pointerup', onRulerUp);
    rulerEl.addEventListener('pointercancel', onRulerUp);

    // Stift-Menü
    circleEl.addEventListener('pointerdown', onCircleDown);
    circleEl.addEventListener('pointermove', onCircleMove);
    circleEl.addEventListener('pointerup', onCircleUp);
    circleEl.addEventListener('pointercancel', onCircleUp);
    circleEl.addEventListener('click', () => {
      if (ignoreCircleClick) ignoreCircleClick = false;
      else toggleMenu();
    });
    toolsEl.addEventListener('click', (event) => {
      const button = event.target.closest('.tool-btn');
      if (button) onToolClick(button.dataset.tool);
    });

    // Zoom: Knöpfe, Mausrad, zwei Finger
    $('ms-zoom-out').addEventListener('click', () => zoomStep(-1));
    $('ms-zoom-in').addEventListener('click', () => zoomStep(1));
    desk.addEventListener('wheel', onWheel, { passive: false });
    desk.addEventListener('pointerdown', onDeskTouchDown);
    desk.addEventListener('pointermove', onDeskTouchMove);
    desk.addEventListener('pointerup', onDeskTouchUp);
    desk.addEventListener('pointercancel', onDeskTouchUp);

    // Leiste
    orientationBtn.addEventListener('click', toggleOrientation);
    undoBtn.addEventListener('click', undo);
    redoBtn.addEventListener('click', redo);
    updateHistoryButtons();
    $('ms-save-as').addEventListener('click', saveAs);
    saveBtn.addEventListener('click', save);
    $('ms-new').addEventListener('click', startNewSheet);
    titleEl.addEventListener('click', renameSheet);

    // Blätter-Reihe: Pfeile und Wischen (nach den Zeichnen-/Zoom-Handlern registriert)
    $('ms-prev').addEventListener('click', () => series && goTo(series.index - 1));
    $('ms-next').addEventListener('click', () => series && goTo(series.index + 1));
    desk.addEventListener('pointerdown', onSwipeDown);
    desk.addEventListener('pointermove', onSwipeMove);
    desk.addEventListener('pointerup', onSwipeUp);
    desk.addEventListener('pointercancel', (event) => {
      if (swipe && event.pointerId === swipe.pointerId) cancelSwipe();
    });

    // Warnen, bevor ungespeicherte Striche beim Schließen/Neuladen verloren gehen
    window.addEventListener('beforeunload', (event) => {
      if (!isDirty()) return;
      event.preventDefault();
      event.returnValue = '';   // für ältere Browser
    });

    // Neue Größe (Fenster, Drehen, Seitenleiste) → Blatt neu einpassen
    new ResizeObserver(() => fitPaper(false)).observe(desk);
    window.addEventListener('resize', () => fitPaper(false));

    loading = openLastSheet();
  }

  function ensureStarted() {
    if (started) return;
    started = true;
    start();
  }

  // Wird aufgerufen, sobald die Mitschrift in der Seitenleiste geöffnet wird
  function show() {
    ensureStarted();
    fitPaper(true);
  }

  return { show, openSheet, openSeries, paintSheet, sheetRenamed, sheetsDeleted };
})();

/* =========================================================
   Kalender-Modul
   ---------------------------------------------------------
   Alles, was der Kalender braucht, steckt in dieser Datei:
     1. Datum-Hilfen
     2. Speichern & Laden (localStorage)
     3. Woche zeichnen
     4. Wochen wechseln (Pfeile + Wischen)
     5. Einträge ziehen (Drag & Drop)
     6. Fenster: hinzufügen, bearbeiten, löschen
     7. Start (init)

   Der Code ist in eine Funktion eingepackt ("Modul-Muster"):
   Alle Variablen bleiben privat, nach außen sichtbar ist nur
   Calendar.init(). Spätere Module können genauso aussehen,
   ohne sich gegenseitig zu stören.
   ========================================================= */

const Calendar = (() => {

  /* ---------- Einstellungen ---------- */
  const STORAGE_KEY = 'schulapp.kalender.eintraege';
  const DAY_NAMES = ['Mo', 'Di', 'Mi', 'Do', 'Fr'];
  const TYPE_NAMES = { test: 'Test', hausaufgabe: 'Hausaufgabe', sonstiges: 'Sonstiges' };
  const SLIDE_MS = 300;        // Dauer der Wochen-Animation
  const SNAP_MS = 220;         // Dauer des Einrastens nach dem Loslassen
  const LONG_PRESS_MS = 350;   // Handy: so lange halten, bis ein Eintrag verschiebbar wird
  const MOVE_THRESHOLD = 6;    // ab so vielen Pixeln Bewegung gilt es als Wischen/Ziehen

  /* ---------- HTML-Elemente ---------- */
  const $ = (id) => document.getElementById(id);
  const viewport = $('cal-viewport');
  const track = $('cal-track');
  const weekEls = track.querySelectorAll('.week');   // [vorige, aktuelle, nächste] Woche
  const titleEl = $('cal-title');
  const entryDialog = $('entry-dialog');
  const confirmDialog = $('confirm-dialog');
  const form = $('entry-form');
  const nameInput = $('field-name');
  const descInput = $('field-description');
  const deleteBtn = $('delete-btn');

  /* ---------- Zustand ---------- */
  let entries = loadEntries();                   // alle Einträge
  let currentMonday = mondayToShow(new Date());  // Montag der angezeigten Woche
  let isAnimating = false;   // läuft gerade eine Animation? Dann keine neue Geste starten
  let gesture = null;        // die aktuelle Maus-/Finger-Bewegung (oder null)
  let ignoreClick = false;   // nach Wischen/Ziehen soll kein Fenster aufgehen
  let editingEntry = null;   // Eintrag im offenen Fenster (null = neuer Eintrag)
  let newEntryDate = null;   // Tag, auf dem ein neuer Eintrag landet


  /* =========================================================
     1. Datum-Hilfen
     Ein Datum wird als Text "JJJJ-MM-TT" gespeichert, z. B. "2026-10-15".
     ========================================================= */

  // Date → "2026-10-15" (in lokaler Zeit, damit es keinen Tag verrutscht)
  function toKey(date) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }

  // "2026-10-15" → Date
  function fromKey(key) {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  // Tage dazuzählen (funktioniert auch über Monats- und Zeitumstellungen hinweg)
  function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  }

  // Montag der Woche, die angezeigt werden soll.
  // Am Wochenende ist die Schulwoche vorbei → dann gleich die nächste Woche zeigen.
  function mondayToShow(date) {
    const weekday = date.getDay();   // 0 = Sonntag, 1 = Montag, … 6 = Samstag
    let shift = 1 - weekday;         // zurück zum Montag
    if (weekday === 0) shift = 1;    // Sonntag → morgen
    if (weekday === 6) shift = 2;    // Samstag → übermorgen
    return addDays(date, shift);
  }

  // "2026-10-15" → "Donnerstag, 15. Oktober"
  function formatLongDate(key) {
    return fromKey(key).toLocaleDateString('de-AT', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  // Überschrift, z. B. "12.–16. Okt. 2026"
  const TITLE_FORMAT = new Intl.DateTimeFormat('de-AT', { day: 'numeric', month: 'short', year: 'numeric' });


  /* =========================================================
     2. Speichern & Laden
     Ein Eintrag sieht so aus:
     { id, type: 'test' | 'hausaufgabe' | 'sonstiges', name, description,
       date: '2026-10-15', y: 0 … 1 (Höhe im Tag) }
     ========================================================= */

  function loadEntries() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
    } catch {
      return [];   // kaputte Daten → mit leerem Kalender starten
    }
  }

  function saveEntries() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  }

  function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }


  /* =========================================================
     3. Woche zeichnen
     ========================================================= */

  // Alle drei Wochen der Schiene neu zeichnen + Überschrift setzen
  function renderAll() {
    renderWeek(weekEls[0], addDays(currentMonday, -7));
    renderWeek(weekEls[1], currentMonday);
    renderWeek(weekEls[2], addDays(currentMonday, 7));
    titleEl.textContent = TITLE_FORMAT.formatRange(currentMonday, addDays(currentMonday, 4));
  }

  // Eine Woche (Mo–Fr) in ein .week-Element zeichnen
  function renderWeek(weekEl, monday) {
    const todayKey = toKey(new Date());
    weekEl.innerHTML = '';

    DAY_NAMES.forEach((dayName, i) => {
      const date = addDays(monday, i);
      const key = toKey(date);

      const day = document.createElement('div');
      day.className = 'day' + (key === todayKey ? ' is-today' : '');
      day.dataset.date = key;
      day.innerHTML = `
        <div class="day-head">
          <span class="day-name">${dayName}</span>
          <span class="day-num">${date.getDate()}</span>
        </div>
        <div class="day-entries"></div>`;

      const area = day.querySelector('.day-entries');
      entries
        .filter((entry) => entry.date === key)
        .forEach((entry) => area.append(createEntryEl(entry)));

      weekEl.append(day);
    });
  }

  // Ein Eintrag als abgerundetes Rechteck: oben der Name, darunter der Typ
  function createEntryEl(entry) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `entry type-${entry.type}`;
    el.dataset.id = entry.id;
    el.style.setProperty('--y', entry.y);

    // textContent statt innerHTML: sicher bei Sonderzeichen
    const name = document.createElement('span');
    name.className = 'entry-name';
    name.textContent = entry.name;
    const type = document.createElement('span');
    type.className = 'entry-type';
    type.textContent = TYPE_NAMES[entry.type];

    el.append(name, type);
    return el;
  }


  /* =========================================================
     4. Wochen wechseln
     Die Schiene enthält 3 Wochen. Normal ist die mittlere sichtbar
     (Verschiebung -100%). Zum Wechseln gleitet die Schiene auf
     0% (vorige) oder -200% (nächste), danach wird neu gezeichnet
     und ohne Animation zurück in die Mitte gesprungen.
     ========================================================= */

  // weeks = -4, -1, 1 oder 4
  function changeWeek(weeks) {
    if (isAnimating) return;
    const target = addDays(currentMonday, weeks * 7);   // 4 Wochen = genau 28 Tage
    const goingBack = weeks < 0;

    // Zielwoche direkt neben die aktuelle legen, dann hingleiten
    renderWeek(goingBack ? weekEls[0] : weekEls[2], target);
    slideTrack(goingBack ? '0%' : '-200%', () => {
      currentMonday = target;
      renderAll();
    });
  }

  function slideTrack(position, whenDone) {
    isAnimating = true;
    track.style.transition = `transform ${SLIDE_MS}ms var(--ease)`;
    track.style.transform = `translate3d(${position}, 0, 0)`;

    setTimeout(() => {
      track.style.transition = 'none';
      if (whenDone) whenDone();
      track.style.transform = 'translate3d(-100%, 0, 0)';
      isAnimating = false;
    }, SLIDE_MS);
  }

  // Während des Wischens folgt die Schiene dem Finger
  function moveSwipe() {
    const width = viewport.clientWidth;
    const dx = Math.max(-width, Math.min(width, gesture.dx));
    track.style.transform = `translate3d(calc(-100% + ${dx}px), 0, 0)`;
  }

  // Beim Loslassen: weit genug oder schnell genug gewischt? → Woche wechseln
  function finishSwipe() {
    const dx = gesture.dx;
    const farEnough = Math.abs(dx) > viewport.clientWidth * 0.2;
    const quickFlick = Math.abs(dx) > 30 && performance.now() - gesture.startTime < 300;

    if (farEnough || quickFlick) changeWeek(dx < 0 ? 1 : -1);
    else slideTrack('-100%');   // zurückfedern
  }


  /* =========================================================
     5. Gesten: Wischen oder Eintrag ziehen?
     - Maus auf Eintrag + bewegen       → Eintrag ziehen
     - Finger auf Eintrag + kurz halten → Eintrag ziehen
     - sonst bewegen (leere Fläche)     → Woche wischen
     - nur antippen/klicken             → Eintrag öffnen (über "click")
     ========================================================= */

  function onPointerDown(event) {
    if (isAnimating || gesture || event.button !== 0) return;
    ignoreClick = false;

    gesture = {
      pointerId: event.pointerId,
      isTouch: event.pointerType !== 'mouse',
      entryEl: event.target.closest('.entry'),
      kind: 'pending',   // 'pending' = noch unklar | 'swipe' | 'drag'
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
      startTime: performance.now(),
    };

    if (gesture.entryEl && gesture.isTouch) {
      gesture.longPressTimer = setTimeout(startDrag, LONG_PRESS_MS);
    }
  }

  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.dx = event.clientX - gesture.startX;
    gesture.dy = event.clientY - gesture.startY;

    if (gesture.kind === 'pending') {
      if (Math.hypot(gesture.dx, gesture.dy) < MOVE_THRESHOLD) return;
      clearTimeout(gesture.longPressTimer);
      if (gesture.entryEl && !gesture.isTouch) startDrag();
      else startSwipe();
    }

    if (gesture.kind === 'swipe') moveSwipe();
    if (gesture.kind === 'drag') moveGhost();
  }

  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    clearTimeout(gesture.longPressTimer);

    if (gesture.kind === 'swipe') finishSwipe();
    if (gesture.kind === 'drag') dropEntry();
    if (gesture.kind !== 'pending') ignoreClick = true;

    viewport.classList.remove('is-grabbing');
    gesture = null;
  }

  // Ab jetzt gehen alle Bewegungen an den Kalender – auch außerhalb des Fensters
  function capturePointer() {
    viewport.setPointerCapture(gesture.pointerId);
    viewport.classList.add('is-grabbing');
  }

  function startSwipe() {
    gesture.kind = 'swipe';
    capturePointer();
  }

  function startDrag() {
    const g = gesture;
    g.kind = 'drag';
    capturePointer();

    // Position des Eintrags und der 5 Tagesspalten merken
    g.rect = g.entryEl.getBoundingClientRect();
    g.columns = [...weekEls[1].querySelectorAll('.day')].map((day) => ({
      day,
      area: day.querySelector('.day-entries').getBoundingClientRect(),
    }));

    // Schwebende Kopie erzeugen, das Original bleibt unsichtbar als Platzhalter stehen
    g.ghost = g.entryEl.cloneNode(true);
    g.ghost.classList.add('is-ghost');
    g.ghost.style.left = g.rect.left + 'px';
    g.ghost.style.top = g.rect.top + 'px';
    g.ghost.style.width = g.rect.width + 'px';
    g.ghost.style.height = g.rect.height + 'px';
    // Die Kopie liegt außerhalb der Spalte → Schriftgröße vom Original übernehmen
    g.ghost.querySelector('.entry-name').style.fontSize =
      getComputedStyle(g.entryEl.querySelector('.entry-name')).fontSize;
    document.body.append(g.ghost);
    g.entryEl.classList.add('is-placeholder');

    if (navigator.vibrate) navigator.vibrate(10);   // kurzes Feedback am Handy (Android)
    moveGhost();
  }

  // Die Kopie folgt exakt dem Finger (nur transform → läuft ruckelfrei)
  function moveGhost() {
    const g = gesture;
    g.ghost.style.transform = `translate3d(${g.dx}px, ${g.dy}px, 0)`;

    // Zielspalte dezent hervorheben, damit klar ist, wo der Eintrag landet
    const target = nearestColumn(g);
    g.columns.forEach((column) => column.day.classList.toggle('is-drop-target', column === target));
  }

  // Die Tagesspalte, deren Mitte der Mitte des Eintrags am nächsten ist
  function nearestColumn(g) {
    const centerX = g.rect.left + g.dx + g.rect.width / 2;
    const distance = (column) => Math.abs(column.area.left + column.area.width / 2 - centerX);
    return g.columns.reduce((best, column) => (distance(column) < distance(best) ? column : best));
  }

  // Loslassen: in die nächste Spalte gleiten lassen, dann speichern
  function dropEntry() {
    const g = gesture;
    const target = nearestColumn(g);

    // Höhe als Anteil 0 … 1 berechnen (gleiche Formel wie im CSS)
    const free = target.area.height - g.rect.height;
    const top = g.rect.top + g.dy - target.area.top;
    const y = free > 0 ? Math.min(Math.max(top / free, 0), 1) : 0;

    const moveX = target.area.left - g.rect.left;
    const moveY = target.area.top + y * free - g.rect.top;
    g.ghost.style.transition = `transform ${SNAP_MS}ms var(--ease), scale ${SNAP_MS}ms var(--ease)`;
    g.ghost.style.transform = `translate3d(${moveX}px, ${moveY}px, 0)`;
    g.ghost.style.scale = '1';

    isAnimating = true;
    setTimeout(() => {
      const entry = entries.find((e) => e.id === g.entryEl.dataset.id);
      entry.date = target.day.dataset.date;
      entry.y = y;
      saveEntries();
      renderAll();
      g.ghost.remove();
      isAnimating = false;
    }, SNAP_MS);
  }


  /* =========================================================
     6. Fenster: hinzufügen, bearbeiten, löschen
     ========================================================= */

  // Neuer Eintrag landet auf heute (wenn diese Woche angezeigt wird), sonst auf Montag
  function openNewEntryDialog() {
    const todayKey = toKey(new Date());
    const weekKeys = DAY_NAMES.map((_, i) => toKey(addDays(currentMonday, i)));
    newEntryDate = weekKeys.includes(todayKey) ? todayKey : weekKeys[0];

    editingEntry = null;
    form.reset();
    $('entry-dialog-title').textContent = 'Neuer Eintrag';
    $('entry-dialog-date').textContent = formatLongDate(newEntryDate);
    deleteBtn.hidden = true;
    entryDialog.showModal();
  }

  function openEditDialog(id) {
    editingEntry = entries.find((entry) => entry.id === id);

    form.reset();
    form.querySelector(`input[name="type"][value="${editingEntry.type}"]`).checked = true;
    nameInput.value = editingEntry.name;
    descInput.value = editingEntry.description;
    $('entry-dialog-title').textContent = 'Eintrag';
    $('entry-dialog-date').textContent = formatLongDate(editingEntry.date);
    deleteBtn.hidden = false;
    entryDialog.showModal();
  }

  // Neuen Eintrag unter die vorhandenen Einträge des Tages setzen
  function placeBelowOthers(entry) {
    const area = weekEls[1].querySelector(`.day[data-date="${entry.date}"] .day-entries`);
    const areaRect = area.getBoundingClientRect();
    const own = area.querySelector(`[data-id="${entry.id}"]`);

    let lowestBottom = 0;
    for (const el of area.children) {
      if (el !== own) lowestBottom = Math.max(lowestBottom, el.getBoundingClientRect().bottom - areaRect.top);
    }

    const top = lowestBottom ? lowestBottom + 8 : 0;
    const free = areaRect.height - own.offsetHeight;
    // ponytail: ist der Tag voll, landet der Eintrag ganz unten (kann überlappen)
    entry.y = free > 0 ? Math.min(top / free, 1) : 0;
  }

  // "Speichern" (das Fenster schließt sich danach von selbst)
  function onSubmit(event) {
    const name = nameInput.value.trim();
    if (!name) {               // nur Leerzeichen eingegeben → Fenster offen lassen
      event.preventDefault();
      nameInput.focus();
      return;
    }

    const data = {
      type: form.querySelector('input[name="type"]:checked').value,
      name,
      description: descInput.value.trim(),
    };

    if (editingEntry) {
      Object.assign(editingEntry, data);
    } else {
      const entry = { id: makeId(), date: newEntryDate, y: 0, ...data };
      entries.push(entry);
      renderAll();               // erst zeichnen, damit die Größe messbar ist …
      placeBelowOthers(entry);   // … dann passend platzieren
    }

    saveEntries();
    renderAll();
  }

  function deleteEditingEntry() {
    entries = entries.filter((entry) => entry !== editingEntry);
    saveEntries();
    confirmDialog.close();
    entryDialog.close();
    renderAll();
  }


  /* =========================================================
     7. Start
     ========================================================= */

  function init() {
    renderAll();

    // Pfeile: innen 1 Woche, außen 4 Wochen
    $('prev4').addEventListener('click', () => changeWeek(-4));
    $('prev1').addEventListener('click', () => changeWeek(-1));
    $('next1').addEventListener('click', () => changeWeek(1));
    $('next4').addEventListener('click', () => changeWeek(4));
    $('add-btn').addEventListener('click', openNewEntryDialog);

    // Gesten im Kalender
    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove);
    viewport.addEventListener('pointerup', onPointerUp);
    viewport.addEventListener('pointercancel', onPointerUp);
    viewport.addEventListener('contextmenu', (event) => event.preventDefault());

    // Klick/Tipp auf einen Eintrag öffnet ihn (auch per Tastatur)
    viewport.addEventListener('click', (event) => {
      const entryEl = event.target.closest('.entry');
      if (entryEl && !ignoreClick) openEditDialog(entryEl.dataset.id);
    });

    // Fenster
    form.addEventListener('submit', onSubmit);
    $('cancel-btn').addEventListener('click', () => entryDialog.close());
    deleteBtn.addEventListener('click', () => confirmDialog.showModal());
    $('confirm-no').addEventListener('click', () => confirmDialog.close());
    $('confirm-yes').addEventListener('click', deleteEditingEntry);
  }

  // Kleiner Selbsttest der Datumslogik (Fehler erscheinen in der Browser-Konsole, F12)
  console.assert(toKey(mondayToShow(new Date(2026, 9, 15))) === '2026-10-12', 'Donnerstag → Montag derselben Woche');
  console.assert(toKey(mondayToShow(new Date(2026, 9, 17))) === '2026-10-19', 'Samstag → nächster Montag');
  console.assert(toKey(addDays(new Date(2026, 9, 12), 28)) === '2026-11-09', '+4 Wochen über die Zeitumstellung');

  return { init };
})();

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
     7. Verknüpfte Mitschriften (anzeigen, auswählen, öffnen)
     8. Start (init)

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
  const SLOTS = 5;             // Plätze pro Tag (Zeilen); auf jedem Platz höchstens ein Eintrag (wie im CSS)

  /* ---------- HTML-Elemente ---------- */
  const $ = (id) => document.getElementById(id);
  const viewport = $('cal-viewport');
  const track = $('cal-track');
  const weekEls = track.querySelectorAll('.week');   // [vorige, aktuelle, nächste] Woche
  const titleEl = $('cal-title');
  const entryDialog = $('entry-dialog');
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
  let dialogLinks = [];      // verknüpfte Ordner/Blätter im offenen Fenster (ids, siehe js/verknuepfung.js)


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
       date: '2026-10-15', slot: 0 … 4 (Platz im Tag, 0 = ganz oben),
       links: ['id', …] (verknüpfte Ordner/Mitschriften, kann fehlen) }
     ========================================================= */

  function loadEntries() {
    let list;
    try {
      list = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
    } catch {
      return [];   // kaputte Daten → mit leerem Kalender starten
    }
    return giveSlots(list);
  }

  // Ältere Einträge hatten statt eines Platzes eine freie Höhe (y von 0 bis 1).
  // Die bekommen hier einen Platz: von oben nach unten in ihrer bisherigen Reihenfolge.
  function giveSlots(list) {
    const byDate = new Map();
    for (const entry of list) {
      if (!byDate.has(entry.date)) byDate.set(entry.date, []);
      byDate.get(entry.date).push(entry);
    }
    for (const dayEntries of byDate.values()) {
      // nach Platz (oder alter Höhe) sortieren und lückenlos von oben durchnummerieren
      dayEntries.sort((a, b) => (a.slot ?? a.y ?? 0) - (b.slot ?? b.y ?? 0));
      // Hinweis: mehr als 5 alte Einträge an einem Tag landen alle auf dem letzten Platz (überlappen)
      dayEntries.forEach((entry, i) => {
        entry.slot = Math.min(i, SLOTS - 1);
        delete entry.y;
      });
    }
    return list;
  }

  // Einträge eines Tages, von oben nach unten (ohne 'except')
  function dayEntries(dateKey, except = null) {
    return entries.filter((e) => e.date === dateKey && e !== except).sort((a, b) => a.slot - b.slot);
  }

  // Einträge eines Tages lückenlos von oben durchnummerieren (0, 1, 2 …)
  function compactDay(dateKey) {
    dayEntries(dateKey).forEach((entry, i) => (entry.slot = i));
  }

  // Erster freier Platz eines Tages (Einträge stehen immer lückenlos von oben) – null, wenn voll
  function firstFreeSlot(dateKey, except = null) {
    const count = dayEntries(dateKey, except).length;
    return count < SLOTS ? count : null;
  }

  function saveEntries() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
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
    el.style.setProperty('--slot', entry.slot);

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

  // Waagrechter Abstand zwischen der Mitte einer Tagesspalte und der Mitte des gezogenen Eintrags
  function columnDistance(g, column) {
    return Math.abs(column.area.left + column.area.width / 2 - (g.rect.left + g.dx + g.rect.width / 2));
  }

  // Die Tagesspalte, die dem Eintrag am nächsten ist
  function nearestColumn(g) {
    return g.columns.reduce((best, column) => (columnDistance(g, column) < columnDistance(g, best) ? column : best));
  }

  // Loslassen: Einträge stehen an jedem Tag lückenlos von oben.
  // - Anderer Tag: der Eintrag kommt unter die vorhandenen (leerer Tag → ganz oben),
  //   egal wie weit unten man ihn loslässt.
  // - Gleicher Tag: die Reihenfolge lässt sich ändern (er rutscht an die Stelle, wo man loslässt).
  // - Tag voll (5): auf den nächsten Tag (links/rechts), an dem noch Platz ist.
  function dropEntry() {
    const g = gesture;
    const entry = entries.find((e) => e.id === g.entryEl.dataset.id);
    const columnsByDistance = [...g.columns].sort((a, b) => columnDistance(g, a) - columnDistance(g, b));

    let target = null;
    let slot = null;
    for (const column of columnsByDistance) {
      const date = column.day.dataset.date;
      if (date === entry.date) {
        // Gleicher Tag: Platz, über dem der Eintrag losgelassen wird (höchstens hinter den anderen)
        const wanted = Math.round((g.rect.top + g.dy - column.area.top) / (column.area.height / SLOTS));
        slot = Math.min(Math.max(wanted, 0), dayEntries(date, entry).length);
      } else {
        slot = firstFreeSlot(date, entry);
      }
      if (slot !== null) {
        target = column;
        break;
      }
    }

    const moveX = target.area.left - g.rect.left;
    const moveY = target.area.top + slot * (target.area.height / SLOTS) - g.rect.top;
    g.ghost.style.transition = `transform ${SNAP_MS}ms var(--ease), scale ${SNAP_MS}ms var(--ease)`;
    g.ghost.style.transform = `translate3d(${moveX}px, ${moveY}px, 0)`;
    g.ghost.style.scale = '1';

    isAnimating = true;
    setTimeout(() => {
      const oldDate = entry.date;
      const newDate = target.day.dataset.date;
      const others = dayEntries(newDate, entry);
      others.splice(slot, 0, entry);                     // an seine Stelle einreihen …
      entry.date = newDate;
      others.forEach((e, i) => (e.slot = i));            // … und alle lückenlos durchnummerieren
      if (oldDate !== newDate) compactDay(oldDate);      // am alten Tag rücken die anderen nach oben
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
    dialogLinks = [];
    renderLinks();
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
    dialogLinks = [...(editingEntry.links || [])];
    renderLinks();
    entryDialog.showModal();
  }

  // Platz für einen neuen Eintrag: oberster freier Platz am gewünschten Tag.
  // Ist der Tag voll, der nächstgelegene Tag dieser Woche mit freiem Platz. null = ganze Woche voll.
  function placeForNewEntry(dateKey) {
    const start = DAY_NAMES.findIndex((_, i) => toKey(addDays(currentMonday, i)) === dateKey);
    const order = [0, 1, -1, 2, -2, 3, -3, 4, -4].map((d) => start + d).filter((i) => i >= 0 && i < DAY_NAMES.length);
    for (const i of order) {
      const date = toKey(addDays(currentMonday, i));
      const slot = firstFreeSlot(date);
      if (slot !== null) return { date, slot };
    }
    return null;
  }

  // "Speichern" (das Fenster schließt sich danach von selbst)
  function onSubmit(event) {
    if (!saveDialog()) event.preventDefault();   // etwas fehlt → Fenster offen lassen
  }

  // Inhalt des Fensters übernehmen. false = ging nicht (Name fehlt, Woche voll)
  function saveDialog() {
    const name = nameInput.value.trim();
    if (!name) {               // nur Leerzeichen eingegeben
      nameInput.value = '';
      nameInput.reportValidity();
      nameInput.focus();
      return false;
    }

    const data = {
      type: form.querySelector('input[name="type"]:checked').value,
      name,
      description: descInput.value.trim(),
      links: [...dialogLinks],
    };

    if (editingEntry) {
      Object.assign(editingEntry, data);
    } else {
      const place = placeForNewEntry(newEntryDate);
      if (!place) {              // alle 25 Plätze der Woche belegt
        alert('Diese Woche ist schon voll (5 Einträge pro Tag).');
        return false;
      }
      editingEntry = { id: Datenbank.newId(), ...place, ...data };
      entries.push(editingEntry);
    }

    saveEntries();
    renderAll();
    return true;
  }

  // Mülleimer: erst nach "Ja" löschen
  async function deleteEditingEntry() {
    if (!(await Rueckfrage.ask('Wirklich löschen?'))) return;
    entries = entries.filter((entry) => entry !== editingEntry);
    compactDay(editingEntry.date);   // die anderen rücken nach oben
    saveEntries();
    entryDialog.close();
    renderAll();
  }


  /* =========================================================
     7. Verknüpfte Mitschriften
     ---------------------------------------------------------
     Im Fenster stehen die verknüpften Ordner und Blätter.
     Antippen öffnet sie in der Mitschrift: alle Blätter der
     Liste als Reihe (wischen/Pfeile), angefangen beim angetippten.
     ========================================================= */

  // Liste im Fenster neu aufbauen (Namen kommen aus der Datenbank)
  let linksTicket = 0;   // zählt die Aufrufe mit, damit nur der neueste die Liste zeichnet
  async function renderLinks() {
    const ticket = ++linksTicket;
    const listEl = $('link-list');
    const links = await Verknuepfung.describe(dialogLinks);
    if (ticket !== linksTicket) return;   // inzwischen neu aufgerufen → sonst stünde alles doppelt da
    listEl.innerHTML = '';
    if (!links.length) listEl.innerHTML = '<p class="link-empty">Noch nichts verknüpft.</p>';

    for (const link of links) {
      const row = document.createElement('div');
      row.className = 'link-row';

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'link-open';
      open.title = 'In Mitschrift öffnen';
      open.innerHTML = Verknuepfung.ICONS[link.kind] + '<span class="link-name"></span><span class="link-count"></span>';
      open.querySelector('.link-name').textContent = link.name;
      if (link.kind === 'folder') {
        const n = link.sheetIds.length;
        open.querySelector('.link-count').textContent = n === 1 ? '1 Blatt' : n + ' Blätter';
      }
      open.addEventListener('click', () => openLinked(link.sheetIds[0]));

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn link-remove';
      remove.setAttribute('aria-label', 'Verknüpfung entfernen');
      remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      remove.addEventListener('click', () => {
        dialogLinks = dialogLinks.filter((id) => id !== link.id);
        renderLinks();
      });

      row.append(open, remove);
      listEl.append(row);
    }
    $('link-open-all').disabled = !links.some((link) => link.sheetIds.length);
  }

  // "Auswählen": Ordnerbaum mit Häkchen
  async function pickLinks() {
    const picked = await Verknuepfung.pick(dialogLinks);
    if (!picked) return;
    dialogLinks = picked;
    renderLinks();
  }

  // Blätter in der Mitschrift öffnen: alle der Liste, angefangen bei startId.
  // Vorher wird der Eintrag gespeichert, damit die Auswahl nicht verloren geht.
  async function openLinked(startId) {
    const ids = await Verknuepfung.sheetIds(dialogLinks);
    if (!ids.length) {
      alert('In den gewählten Ordnern ist noch keine Mitschrift.');
      return;
    }
    if (!saveDialog()) return;
    entryDialog.close();
    showModule('mitschrift');   // showModule kommt aus app.js
    await Mitschrift.openSeries(ids, Math.max(0, ids.indexOf(startId)));
  }


  /* =========================================================
     8. Start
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
    deleteBtn.addEventListener('click', deleteEditingEntry);
    $('link-pick').addEventListener('click', pickLinks);
    $('link-open-all').addEventListener('click', () => openLinked(null));

    // Bleibt die App über Mitternacht offen (z. B. am Handy im Hintergrund),
    // wandert die helle "Heute"-Spalte beim Zurückkommen auf den neuen Tag
    let shownDay = toKey(new Date());
    document.addEventListener('visibilitychange', () => {
      const today = toKey(new Date());
      if (document.hidden || today === shownDay || gesture || isAnimating) return;
      shownDay = today;
      renderAll();
    });
  }

  // Kleiner Selbsttest der Datumslogik (Fehler erscheinen in der Browser-Konsole, F12)
  console.assert(toKey(mondayToShow(new Date(2026, 9, 15))) === '2026-10-12', 'Donnerstag → Montag derselben Woche');
  console.assert(toKey(mondayToShow(new Date(2026, 9, 17))) === '2026-10-19', 'Samstag → nächster Montag');
  console.assert(toKey(addDays(new Date(2026, 9, 12), 28)) === '2026-11-09', '+4 Wochen über die Zeitumstellung');

  return { init };
})();

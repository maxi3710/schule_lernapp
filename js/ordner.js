/* =========================================================
   Ordner-Modul
   ---------------------------------------------------------
   Mitschriften in Ordnern, wie im Datei-Explorer.
     1. Ordnerbaum (aufklappen, zuklappen, "Zurück")
     2. "Neuer Ordner", Umbenennen, Löschen (Ordner und Blätter)
     3. Speichern-Modus (für "Speichern unter" in der Mitschrift)
     4. Vorschau
     5. Umsortieren per Ziehen
     6. Start

   Ordner und Blätter stehen in der Datenbank im Speicher
   'eintraege' (siehe js/gemeinsam.js):
   { id, kind: 'folder' | 'sheet', name, parentId, order }
   ========================================================= */

const Ordner = (() => {

  const DOUBLE_CLICK_MS = 400;   // zwei Klicks innerhalb dieser Zeit = Doppelklick
  const LONG_PRESS_MS = 350;     // Finger/Stift: so lange halten, bis sich eine Zeile ziehen lässt
  const DRAG_THRESHOLD = 5;      // Maus: ab so vielen Pixeln Bewegung wird gezogen
  const SNAP_MS = 200;           // Dauer des Einrastens nach dem Loslassen

  const ICONS = {
    chevron: '<svg class="of-chevron" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
    folder: '<svg class="of-icon" viewBox="0 0 24 24"><path class="of-fill" d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/></svg>',
    sheet: '<svg class="of-icon" viewBox="0 0 24 24"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 12h5M10 15.5h5"/></svg>',
  };

  /* ---------- HTML-Elemente ---------- */
  const $ = (id) => document.getElementById(id);
  const section = document.querySelector('section[data-module="ordner"]');
  const tree = $('of-tree');
  const backBtn = $('of-back');
  const previewDesk = $('of-preview-desk');
  const previewCanvas = $('of-preview-canvas');
  const previewCtx = previewCanvas.getContext('2d', { alpha: false });

  /* ---------- Zustand ---------- */
  let started = false;
  let entries = [];             // alle Ordner und Blätter (nur Name und Lage, ohne Striche)
  const expanded = new Set();   // ids der aufgeklappten Ordner
  let currentId = null;         // gewählter Ordner (null = oberste Ebene)
  let selectedSheetId = null;   // angetipptes Blatt (für Umbenennen/Löschen) oder null
  let lastClick = { id: null, time: 0 };
  let saveMode = null;          // während "Speichern unter": { resolve }
  let previewId = null;         // Blatt in der Vorschau …
  let previewSheet = null;      // … und sein Inhalt (Striche)
  let previewFrame = 0;
  let drag = null;              // laufendes Ziehen einer Zeile (oder null)
  let ignoreClick = false;      // nach dem Ziehen keinen Klick auslösen


  /* =========================================================
     1. Ordnerbaum
     ========================================================= */

  const findEntry = (id) => entries.find((entry) => entry.id === id);

  // Inhalt eines Ordners (null = oberste Ebene): immer zuerst alle Ordner, darunter
  // alle Blätter – jede Gruppe in ihrer gespeicherten Reihenfolge (siehe js/gemeinsam.js)
  function childrenOf(parentId) {
    return Ordnerbaum.children(entries, parentId);
  }

  // Baum neu zeichnen: jeder aufgeklappte Ordner zeigt darunter seinen Inhalt (eingerückt)
  function renderTree() {
    const focusedId = tree.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    tree.innerHTML = '';
    const addLevel = (parentId, depth) => {
      for (const entry of childrenOf(parentId)) {
        tree.append(createRow(entry, depth));
        if (entry.kind === 'folder' && expanded.has(entry.id)) addLevel(entry.id, depth + 1);
      }
    };
    addLevel(null, 0);
    if (!entries.length) tree.innerHTML = '<p class="of-empty">Noch keine Ordner oder Blätter.</p>';
    if (focusedId) tree.querySelector(`[data-id="${focusedId}"]`)?.focus();   // Tastatur-Fokus bleibt auf der Zeile
    backBtn.disabled = currentId === null;

    // Speichern-Modus: Knöpfe zeigen und sagen, wohin gespeichert wird
    section.classList.toggle('is-saving', Boolean(saveMode));
    $('of-save').hidden = !saveMode;
    $('of-save-target').textContent = 'Speichern in: ' + (currentId ? findEntry(currentId).name : 'Oberste Ebene');

    // Leiste unten: angetipptes Blatt oder gewählten Ordner umbenennen/löschen
    // (nicht während "Speichern unter")
    const target = actionTarget();
    $('of-actions').hidden = !target || Boolean(saveMode);
    if (target) {
      const what = target.kind === 'folder' ? 'Ordner' : 'Blatt';
      $('of-actions-name').textContent = target.name;
      $('of-rename').setAttribute('aria-label', what + ' umbenennen');
      $('of-delete').setAttribute('aria-label', what + ' löschen');
    }
  }

  // Eine Zeile: Pfeil (nur Ordner), Symbol, Name
  function createRow(entry, depth) {
    const isFolder = entry.kind === 'folder';
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'of-row ' + (isFolder ? 'is-folder' : 'is-sheet');
    row.classList.toggle('is-open', expanded.has(entry.id));
    row.classList.toggle('is-current', entry.id === currentId);
    row.classList.toggle('is-previewed', entry.id === previewId && !saveMode);
    row.classList.toggle('is-selected', entry.id === selectedSheetId && !saveMode);
    row.dataset.id = entry.id;
    row.dataset.depth = depth;
    row.style.setProperty('--depth', depth);
    if (isFolder) row.setAttribute('aria-expanded', expanded.has(entry.id));

    row.innerHTML = isFolder
      ? ICONS.chevron + ICONS.folder + '<span class="of-name"></span>'
      : '<span class="of-chevron"></span>' + ICONS.sheet + '<span class="of-name"></span>';
    row.querySelector('.of-name').textContent = entry.name;   // textContent: sicher bei Sonderzeichen
    return row;
  }

  function onTreeClick(event) {
    const row = event.target.closest('.of-row');
    if (!row || ignoreClick) return;
    const entry = findEntry(row.dataset.id);

    // Doppelklick erkennen (funktioniert genauso mit Maus und Finger)
    const now = performance.now();
    const isDouble = lastClick.id === entry.id && now - lastClick.time < DOUBLE_CLICK_MS;
    lastClick = { id: entry.id, time: isDouble ? 0 : now };

    // Ordner: jeder Klick klappt sofort auf bzw. zu – auch ganz schnell hintereinander
    if (entry.kind === 'folder') {
      selectedSheetId = null;   // ab jetzt gilt die Leiste unten wieder dem Ordner
      toggleFolder(entry);
    } else if (!saveMode) {
      selectedSheetId = entry.id;   // Blatt antippen: auswählen (zum Umbenennen/Löschen)
      if (isDouble || event.detail === 0) openPreview(entry.id);   // Doppelklick (Tastatur: Enter) → Vorschau
      else renderTree();
    }
  }

  // Klick auf einen Ordner: aufklappen und hineingehen – oder zuklappen und eine Ebene hinauf
  function toggleFolder(folder) {
    if (expanded.has(folder.id)) {
      expanded.delete(folder.id);
      currentId = folder.parentId;
    } else {
      expanded.add(folder.id);
      currentId = folder.id;
    }
    renderTree();
  }

  // "Zurück": genau eine Ebene nach oben (den aktuellen Ordner zuklappen)
  function goBack() {
    if (currentId === null) return;
    toggleFolder(findEntry(currentId));
  }


  /* =========================================================
     2. "Neuer Ordner"
     ========================================================= */

  async function createFolder() {
    const name = await Namensfenster.ask({ title: 'Neuer Ordner', placeholder: 'Name des Ordners', confirm: 'Anlegen' });
    if (!name) return;

    // Neue Ordner kommen hinter die vorhandenen Ordner, also vor die Blätter
    const folder = { id: Datenbank.newId(), kind: 'folder', name, parentId: currentId, order: 0 };
    const siblings = childrenOf(currentId);
    const lastFolder = siblings.map((entry) => entry.kind).lastIndexOf('folder');
    siblings.splice(lastFolder + 1, 0, folder);
    entries.push(folder);
    await saveOrder(siblings);

    renderTree();
    tree.querySelector(`[data-id="${folder.id}"]`).scrollIntoView({ block: 'nearest' });
  }

  // Woran arbeiten "Umbenennen" und "Löschen"? Ein angetipptes Blatt – sonst der gewählte Ordner
  function actionTarget() {
    return findEntry(selectedSheetId) || findEntry(currentId) || null;
  }

  // Ordner oder Blatt umbenennen (der alte Name steht schon im Feld)
  async function renameEntry() {
    const entry = actionTarget();
    if (!entry) return;
    const isFolder = entry.kind === 'folder';
    const name = await Namensfenster.ask({
      title: isFolder ? 'Ordner umbenennen' : 'Blatt umbenennen',
      placeholder: isFolder ? 'Name des Ordners' : 'Name des Blattes',
      confirm: 'Umbenennen',
      value: entry.name,
    });
    if (!name || name === entry.name) return;
    try {
      await Datenbank.put([['eintraege', { ...entry, name }]]);
      entry.name = name;
      if (!isFolder) Mitschrift.sheetRenamed(entry.id, name);   // ist es gerade offen? Name dort auch ändern
    } catch (error) {
      alert('Umbenennen hat leider nicht geklappt.\n' + error);
    }
    renderTree();
    renderPreview();
  }

  // Alles, was in einem Ordner liegt – auch in Unterordnern, beliebig tief
  function allInside(folderId) {
    const result = [];
    for (const child of entries.filter((entry) => entry.parentId === folderId)) {
      result.push(child);
      if (child.kind === 'folder') result.push(...allInside(child.id));
    }
    return result;
  }

  // Ordner (samt Inhalt) oder Blatt löschen – erst nach "Ja"
  async function deleteEntry() {
    const entry = actionTarget();
    if (!entry) return;
    const inside = entry.kind === 'folder' ? allInside(entry.id) : [];
    const sheets = inside.filter((e) => e.kind === 'sheet').length;
    const folders = inside.length - sheets;
    const parts = [];
    if (folders) parts.push(folders === 1 ? '1 Unterordner' : folders + ' Unterordner');
    if (sheets) parts.push(sheets === 1 ? '1 Blatt' : sheets + ' Blätter');
    const detail = parts.length ? 'Darin wird auch gelöscht: ' + parts.join(' und ') + '.' : '';
    if (!(await Rueckfrage.ask(`„${entry.name}“ wirklich löschen?`, detail))) return;

    // Einträge im Ordnerbaum und die Striche der Blätter – in einem Schritt (alles oder nichts)
    const gone = [entry, ...inside];
    const items = gone.map((e) => ['eintraege', e.id]);
    for (const e of gone) if (e.kind === 'sheet') items.push(['blaetter', e.id]);
    try {
      await Datenbank.remove(items);
    } catch (error) {
      alert('Löschen hat leider nicht geklappt.\n' + error);
      return;
    }

    const goneIds = new Set(gone.map((e) => e.id));
    entries = entries.filter((e) => !goneIds.has(e.id));
    for (const id of goneIds) expanded.delete(id);
    if (goneIds.has(previewId)) {   // Blatt in der Vorschau ist weg → Vorschau leeren
      previewId = null;
      previewSheet = null;
    }
    selectedSheetId = null;
    if (entry.kind === 'folder') currentId = entry.parentId;   // eine Ebene höher weitermachen
    Mitschrift.sheetsDeleted(goneIds);                         // war eins davon in der Mitschrift offen?
    await saveOrder(childrenOf(entry.parentId));               // Lücke in der Reihenfolge schließen
    renderTree();
    renderPreview();
  }

  // Positionen einer Geschwister-Liste durchnummerieren und speichern
  async function saveOrder(list) {
    list.forEach((entry, index) => (entry.order = index));
    try {
      await Datenbank.put(list.map((entry) => ['eintraege', entry]));
    } catch (error) {
      alert('Speichern hat leider nicht geklappt.\n' + error);
    }
  }


  /* =========================================================
     3. Speichern-Modus
     ---------------------------------------------------------
     Mitschrift oder Diktat ruft chooseFolder() auf und wartet auf
     die Antwort: { parentId } nach "Speichern" (null = oberste Ebene)
     oder null nach "Abbrechen". Danach geht es zurück zu returnTo.
     ========================================================= */

  function chooseFolder(returnTo = 'mitschrift') {
    return new Promise((resolve) => {
      saveMode = { resolve, returnTo };
      showModule('ordner');   // showModule kommt aus app.js
    });
  }

  // Speichern-Modus beenden und zurück, woher man kam (nur bei den Knöpfen)
  function finishSaveMode(choice) {
    if (!saveMode) return null;
    const { resolve, returnTo } = saveMode;
    saveMode = null;
    resolve(choice);
    return returnTo;
  }

  // Ein anderer Bereich wird geöffnet (siehe app.js) → "Speichern unter" ist abgebrochen
  function leave() {
    finishSaveMode(null);
  }


  /* =========================================================
     4. Vorschau
     ---------------------------------------------------------
     Malt das Blatt mit demselben Code wie die Mitschrift
     (Mitschrift.paintSheet). Nur zum Ansehen.
     ========================================================= */

  async function openPreview(id) {
    try {
      previewSheet = await Datenbank.get('blaetter', id);
    } catch (error) {
      console.warn('Vorschau konnte nicht geladen werden:', error);
      previewSheet = null;
    }
    previewId = previewSheet ? id : null;
    renderTree();
    renderPreview();
  }

  function renderPreview() {
    const showing = Boolean(previewSheet) && !saveMode;
    $('of-preview-head').hidden = !showing;
    previewCanvas.hidden = !showing;
    $('of-preview-hint').hidden = showing;
    if (!showing) return;
    $('of-preview-name').textContent = findEntry(previewId)?.name ?? '';

    // Blatt so groß wie möglich mittig einpassen, auf ganze Gerätepixel gerundet (scharf)
    const margin = Math.min(previewDesk.clientWidth, previewDesk.clientHeight) < 500 ? 10 : 24;
    const availWidth = previewDesk.clientWidth - 2 * margin;
    const availHeight = previewDesk.clientHeight - 2 * margin;
    if (availWidth <= 0 || availHeight <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const ratio = previewSheet.width / previewSheet.height;
    const width = Math.round(Math.min(availWidth, availHeight * ratio) * dpr) / dpr;
    const height = Math.round((width / ratio) * dpr) / dpr;
    const left = Math.round(((previewDesk.clientWidth - width) / 2) * dpr) / dpr;
    const top = Math.round(((previewDesk.clientHeight - height) / 2) * dpr) / dpr;

    previewCanvas.style.width = width + 'px';
    previewCanvas.style.height = height + 'px';
    previewCanvas.style.transform = `translate(${left}px, ${top}px)`;
    previewCanvas.width = Math.round(width * dpr);
    previewCanvas.height = Math.round(height * dpr);
    const scale = previewCanvas.width / previewSheet.width;
    previewCtx.setTransform(scale, 0, 0, scale, 0, 0);
    Mitschrift.paintSheet(previewCtx, previewSheet);
  }

  // "In Mitschrift bearbeiten": genau dieses Blatt in der Mitschrift öffnen
  async function editInMitschrift() {
    if (await Mitschrift.openSheet(previewId)) showModule('mitschrift');
  }


  /* =========================================================
     5. Umsortieren per Ziehen
     ---------------------------------------------------------
     Eine Zeile lässt sich innerhalb ihres Ordners nach oben oder
     unten ziehen – Ordner nur zwischen Ordnern, Blätter nur zwischen
     Blättern (Ordner stehen immer oben). Ein "Block" ist eine Zeile samt allem, was bei
     einem aufgeklappten Ordner darunter angezeigt wird. Die anderen
     Blöcke rücken weich zur Seite, beim Loslassen rastet die Zeile ein.
     Maus: einfach ziehen. Finger/Stift: kurz gedrückt halten
     (sonst wird ganz normal durch die Liste gewischt).
     ========================================================= */

  function onRowPointerDown(event) {
    const row = event.target.closest('.of-row');
    if (!row || drag || saveMode || event.button !== 0) return;
    ignoreClick = false;
    drag = {
      pointerId: event.pointerId,
      row,
      entry: findEntry(row.dataset.id),
      startX: event.clientX,
      startY: event.clientY,
      isTouch: event.pointerType !== 'mouse',
      active: false,   // false = noch unklar, ob gezogen oder nur geklickt wird
    };
    if (drag.isTouch) drag.timer = setTimeout(beginDrag, LONG_PRESS_MS);
  }

  function onRowPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, dy) < DRAG_THRESHOLD) return;
      if (drag.isTouch) {   // Finger bewegt sich vor dem Halten → das ist Wischen, kein Ziehen
        clearTimeout(drag.timer);
        drag = null;
        return;
      }
      beginDrag();
    }
    moveDrag(dy);
  }

  function onRowPointerUp(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    clearTimeout(drag.timer);
    if (drag.active) dropDrag();
    else drag = null;
  }

  function beginDrag() {
    const d = drag;
    d.active = true;
    ignoreClick = true;
    tree.setPointerCapture(d.pointerId);   // Bewegungen kommen auch außerhalb der Liste an
    if (navigator.vibrate) navigator.vibrate(10);

    d.blocks = siblingBlocks(d.entry.parentId, d.entry.kind);
    d.me = d.blocks.find((block) => block.id === d.entry.id);
    for (const row of d.me.rows) row.classList.add('is-dragging');   // ein offener Ordner nimmt seinen Inhalt mit
    tree.classList.add('is-sorting');
    moveDrag(0);
  }

  // Alle Einträge derselben Art (Ordner oder Blatt) im selben Ordner als Blöcke,
  // mit Lage auf dem Bildschirm
  function siblingBlocks(parentId, kind) {
    const siblingIds = new Set(childrenOf(parentId).filter((entry) => entry.kind === kind).map((entry) => entry.id));
    const blocks = [];
    let block = null;
    let siblingDepth = 0;
    for (const row of tree.querySelectorAll('.of-row')) {
      const depth = Number(row.dataset.depth);
      if (siblingIds.has(row.dataset.id)) {
        siblingDepth = depth;
        block = { id: row.dataset.id, rows: [row] };
        blocks.push(block);
      } else if (block && depth > siblingDepth) {
        block.rows.push(row);   // gehört zum aufgeklappten Ordner darüber
      } else {
        block = null;
      }
    }
    for (const b of blocks) {
      const first = b.rows[0].getBoundingClientRect();
      const last = b.rows[b.rows.length - 1].getBoundingClientRect();
      b.top = first.top;
      b.height = last.bottom - first.top;
    }
    return blocks;
  }

  // Gezogener Block folgt dem Finger/der Maus (nur innerhalb seines Ordners),
  // die anderen rücken an ihre künftigen Plätze
  function moveDrag(dy) {
    const d = drag;
    const first = d.blocks[0];
    const last = d.blocks[d.blocks.length - 1];
    const offset = Math.min(Math.max(dy, first.top - d.me.top), last.top + last.height - d.me.top - d.me.height);
    for (const row of d.me.rows) row.style.transform = `translateY(${offset}px)`;

    // Neue Stelle: Nach unten überholt man einen Block, sobald die eigene Unterkante
    // seine Mitte erreicht – nach oben, sobald die eigene Oberkante sie erreicht
    const top = d.me.top + offset;
    const bottom = top + d.me.height;
    const others = d.blocks.filter((block) => block !== d.me);
    d.target = others.filter((block) => {
      const middle = block.top + block.height / 2;
      return block.top < d.me.top ? middle <= top : middle < bottom;
    }).length;

    const newOrder = [...others];
    newOrder.splice(d.target, 0, d.me);
    let y = first.top;
    for (const block of newOrder) {
      block.finalTop = y;
      if (block !== d.me) for (const row of block.rows) row.style.transform = `translateY(${y - block.top}px)`;
      y += block.height;
    }
  }

  // Loslassen: an den neuen Platz gleiten lassen, dann Reihenfolge speichern
  function dropDrag() {
    const d = drag;
    for (const row of d.me.rows) {
      row.classList.add('is-dropping');
      row.style.transform = `translateY(${d.me.finalTop - d.me.top}px)`;
    }
    setTimeout(async () => {
      const ordered = d.blocks.filter((block) => block !== d.me).map((block) => findEntry(block.id));
      ordered.splice(d.target, 0, d.entry);
      await saveOrder(ordered);
      drag = null;
      tree.classList.remove('is-sorting');
      renderTree();
    }, SNAP_MS);
  }


  /* =========================================================
     6. Start
     ========================================================= */

  function start() {
    tree.addEventListener('click', onTreeClick);

    // Umsortieren
    tree.addEventListener('pointerdown', onRowPointerDown);
    tree.addEventListener('pointermove', onRowPointerMove);
    tree.addEventListener('pointerup', onRowPointerUp);
    tree.addEventListener('pointercancel', onRowPointerUp);
    tree.addEventListener('contextmenu', (event) => event.preventDefault());   // kein Menü bei langem Drücken
    // Während gezogen wird, darf die Liste nicht scrollen (Handy)
    tree.addEventListener('touchmove', (event) => {
      if (drag && drag.active) event.preventDefault();
    }, { passive: false });
    backBtn.addEventListener('click', goBack);
    $('of-new-folder').addEventListener('click', createFolder);
    $('of-rename').addEventListener('click', renameEntry);
    $('of-delete').addEventListener('click', deleteEntry);

    // Speichern-Modus: beide Knöpfe führen zurück, woher man kam (Mitschrift oder Diktat)
    $('of-save-ok').addEventListener('click', () => {
      showModule(finishSaveMode({ parentId: currentId }) || 'mitschrift');
    });
    $('of-save-cancel').addEventListener('click', () => {
      showModule(finishSaveMode(null) || 'mitschrift');
    });

    // Vorschau
    $('of-edit').addEventListener('click', editInMitschrift);
    new ResizeObserver(() => {
      cancelAnimationFrame(previewFrame);
      previewFrame = requestAnimationFrame(renderPreview);   // höchstens einmal pro Bild neu malen
    }).observe(previewDesk);
  }

  // Wird aufgerufen, sobald "Ordner" geöffnet wird: immer frisch aus der Datenbank laden
  async function show() {
    if (!started) {
      started = true;
      start();
    }
    try {
      entries = await Datenbank.getAll('eintraege');
      // Das Blatt in der Vorschau kann inzwischen in der Mitschrift geändert worden sein
      if (previewId) previewSheet = await Datenbank.get('blaetter', previewId);
    } catch (error) {
      console.warn('Ordner konnten nicht geladen werden:', error);
    }
    renderTree();
    renderPreview();
  }

  return { show, chooseFolder, leave };
})();

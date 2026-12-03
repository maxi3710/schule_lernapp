/* =========================================================
   Gemeinsame Helfer
   ---------------------------------------------------------
   Dinge, die mehrere Bereiche brauchen:
     1. Datenbank (IndexedDB) für Mitschriften, Ordner und Diktat-Ton
     2. Namensfenster ("Neues Blatt", "Neuer Ordner", Umbenennen)
     3. Rückfrage mit Ja/Nein (z. B. "Wirklich löschen?")
     4. Ordnerbaum-Helfer (Reihenfolge, Blätter in einem Ordner)
   ========================================================= */


/* =========================================================
   1. Datenbank
   ---------------------------------------------------------
   Drei Speicher:
   - 'blaetter':  Inhalt eines Blattes  { id, width, height, strokes }
   - 'eintraege': Ordner und Blätter im Ordnerbaum
                  { id, kind: 'folder' | 'sheet', name, parentId, order }
                  parentId = Ordner, in dem der Eintrag liegt (null = oberste Ebene)
                  order    = Position innerhalb dieses Ordners
   Ein Blatt hat in beiden Speichern dieselbe id. Der Ordnerbaum
   braucht so nur die kleinen Einträge, nicht alle Striche.
   - 'tonstuecke': Diktat-Abschnitte, die noch nicht in Text
                   umgewandelt sind  { id, audio }  (siehe js/diktat.js)
   ========================================================= */

const Datenbank = (() => {
  let opening = null;

  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('schulapp', 3);
        request.onupgradeneeded = (event) => upgrade(request.result, request.transaction, event.oldVersion);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close();   // eine neuere App-Version (anderer Tab) nicht blockieren
          resolve(db);
        };
        request.onerror = () => {
          opening = null;   // beim nächsten Zugriff neu versuchen
          reject(request.error);
        };
      });
    }
    return opening;
  }

  // Aufbau bzw. Umbau der Datenbank – läuft nur einmal je neuer Version
  function upgrade(db, transaction, oldVersion) {
    if (oldVersion < 1) db.createObjectStore('blaetter', { keyPath: 'id' });
    if (oldVersion < 2) {
      const entries = db.createObjectStore('eintraege', { keyPath: 'id' });
      // Blätter aus der Zeit vor den Ordnern übernehmen: oberste Ebene, "Blatt 1", "Blatt 2", …
      transaction.objectStore('blaetter').getAllKeys().onsuccess = (event) => {
        event.target.result.forEach((id, index) => {
          entries.put({ id, kind: 'sheet', name: `Blatt ${index + 1}`, parentId: null, order: index });
        });
      };
    }
    if (oldVersion < 3) db.createObjectStore('tonstuecke', { keyPath: 'id' });
  }

  // Eine Transaktion ausführen und warten, bis sie fertig ist
  async function run(storeNames, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeNames, mode);
      const request = work(transaction);
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  return {
    // Ein Objekt holen (undefined, wenn es das nicht gibt)
    get: (store, id) => run(store, 'readonly', (t) => t.objectStore(store).get(id)),

    // Alle Objekte eines Speichers holen
    getAll: (store) => run(store, 'readonly', (t) => t.objectStore(store).getAll()),

    // Mehrere Objekte auf einmal speichern, alles oder nichts:
    // put([['blaetter', blatt], ['eintraege', eintrag]])
    put(items) {
      if (!items.length) return Promise.resolve();
      const stores = [...new Set(items.map(([store]) => store))];
      return run(stores, 'readwrite', (t) => {
        for (const [store, value] of items) t.objectStore(store).put(value);
      });
    },

    // Mehrere Objekte auf einmal löschen, alles oder nichts:
    // remove([['blaetter', id], ['eintraege', id]])
    remove(items) {
      if (!items.length) return Promise.resolve();
      const stores = [...new Set(items.map(([store]) => store))];
      return run(stores, 'readwrite', (t) => {
        for (const [store, id] of items) t.objectStore(store).delete(id);
      });
    },

    // Einen ganzen Speicher leeren
    clear: (store) => run(store, 'readwrite', (t) => t.objectStore(store).clear()),

    // Neue, eindeutige id (Zeit + Zufall)
    newId: () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
  };
})();


/* =========================================================
   2. Namensfenster
   ---------------------------------------------------------
   Namensfenster.ask({ title, placeholder, confirm, value }) zeigt ein
   Fenster mit Textfeld (value = vorausgefüllter Name, optional). Ergebnis: der eingegebene Name – oder
   null bei "Abbrechen". Ein leerer Name ist nicht erlaubt.
   ========================================================= */

const Namensfenster = (() => {
  const dialog = document.getElementById('name-dialog');
  const form = document.getElementById('name-form');
  const input = document.getElementById('name-input');
  const cancelBtn = document.getElementById('name-cancel');
  const EMPTY_MESSAGE = 'Bitte einen Namen eingeben.';

  // Auch nur Leerzeichen gelten als leer → der Browser verhindert das Absenden
  input.addEventListener('input', () => input.setCustomValidity(input.value.trim() ? '' : EMPTY_MESSAGE));

  function ask({ title, placeholder, confirm, value = '' }) {
    document.getElementById('name-title').textContent = title;
    document.getElementById('name-ok').textContent = confirm;
    input.value = value;
    input.placeholder = placeholder;
    input.setCustomValidity(value.trim() ? '' : EMPTY_MESSAGE);

    return new Promise((resolve) => {
      const finish = (name) => {
        form.onsubmit = null;
        cancelBtn.onclick = null;
        dialog.oncancel = null;
        resolve(name);
      };
      form.onsubmit = () => finish(input.value.trim());   // das Fenster schließt sich danach von selbst
      cancelBtn.onclick = () => {
        dialog.close();
        finish(null);
      };
      dialog.oncancel = () => finish(null);                // Esc-Taste
      dialog.showModal();
      input.select();   // vorausgefüllter Name ist markiert → einfach lostippen ersetzt ihn
    });
  }

  return { ask };
})();


/* =========================================================
   3. Rückfrage (Ja/Nein)
   ---------------------------------------------------------
   Rueckfrage.ask(text, detail) zeigt ein kleines Fenster.
   Ergebnis: true bei "Ja", false bei "Nein" oder Esc.
   ========================================================= */

const Rueckfrage = (() => {
  const dialog = document.getElementById('ask-dialog');

  function ask(text, detail = '') {
    document.getElementById('ask-text').textContent = text;
    const detailEl = document.getElementById('ask-detail');
    detailEl.textContent = detail;
    detailEl.hidden = !detail;

    return new Promise((resolve) => {
      const finish = (answer) => {
        document.getElementById('ask-yes').onclick = null;
        document.getElementById('ask-no').onclick = null;
        dialog.oncancel = null;
        dialog.close();
        resolve(answer);
      };
      document.getElementById('ask-yes').onclick = () => finish(true);
      document.getElementById('ask-no').onclick = () => finish(false);
      dialog.oncancel = () => finish(false);   // Esc-Taste
      dialog.showModal();
    });
  }

  return { ask };
})();


/* =========================================================
   4. Ordnerbaum-Helfer
   ---------------------------------------------------------
   Arbeiten mit der Liste aus dem Speicher 'eintraege'.
   Reihenfolge überall gleich: zuerst die Ordner, dann die Blätter,
   jede Gruppe nach ihrer gespeicherten Position.
   ========================================================= */

const Ordnerbaum = (() => {
  const KIND_RANK = { folder: 0, sheet: 1 };

  // Inhalt eines Ordners (null = oberste Ebene), richtig sortiert
  function children(entries, parentId) {
    return entries
      .filter((entry) => entry.parentId === parentId)
      .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.order - b.order);
  }

  // Alles in einem Ordner – auch in Unterordnern, beliebig tief – in Baum-Reihenfolge
  function allInside(entries, folderId) {
    return children(entries, folderId).flatMap((child) =>
      child.kind === 'folder' ? [child, ...allInside(entries, child.id)] : [child]);
  }

  // Nur die Blätter darin
  function sheetsInside(entries, folderId) {
    return allInside(entries, folderId).filter((entry) => entry.kind === 'sheet');
  }

  // Position für einen neuen Eintrag: ans Ende des Ordners
  function nextOrder(entries, parentId) {
    return entries.filter((e) => e.parentId === parentId).reduce((max, e) => Math.max(max, e.order + 1), 0);
  }

  return { children, allInside, sheetsInside, nextOrder };
})();

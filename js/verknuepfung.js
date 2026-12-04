/* =========================================================
   Verknüpfungs-Modul
   ---------------------------------------------------------
   Verbindet Kalender-Einträge mit Ordnern und Mitschriften.
     1. Auswahl-Fenster (Ordner und Blätter anhaken)
     2. Verknüpfungen auflösen (Namen, Blätter zum Öffnen)

   Ein Kalender-Eintrag speichert nur die ids der gewählten
   Ordner/Blätter: links: ['id1', 'id2', …]. Ein Ordner steht
   für alle Blätter darin (auch in Unterordnern) – auch solche,
   die erst später dazukommen. Gelöschtes wird einfach übersprungen.
   ========================================================= */

const Verknuepfung = (() => {

  const ICONS = {
    folder: '<svg class="lk-icon is-folder" viewBox="0 0 24 24"><path class="lk-fill" d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/></svg>',
    sheet: '<svg class="lk-icon" viewBox="0 0 24 24"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 12h5M10 15.5h5"/></svg>',
  };

  const $ = (id) => document.getElementById(id);
  const dialog = $('link-dialog');
  const treeEl = $('link-tree');

  // Alle Ordner und Blätter aus der Datenbank (bei Fehlern: leer)
  async function loadEntries() {
    try {
      return await Datenbank.getAll('eintraege');
    } catch (error) {
      console.warn('Ordner konnten nicht geladen werden:', error);
      return [];
    }
  }


  /* =========================================================
     1. Auswahl-Fenster
     ---------------------------------------------------------
     pick(links) zeigt den ganzen Ordnerbaum mit Häkchen.
     Ergebnis: die neue Liste der ids – oder null bei "Abbrechen".
     Ist ein Ordner angehakt, ist sein Inhalt automatisch mit dabei
     (grau angehakt, nicht einzeln wählbar).
     ========================================================= */

  async function pick(links) {
    const entries = await loadEntries();
    const chosen = new Set(links);

    // Baum als flache Liste in Anzeige-Reihenfolge: [{ entry, depth }]
    const rows = [];
    const walk = (parentId, depth) => {
      for (const entry of Ordnerbaum.children(entries, parentId)) {
        rows.push({ entry, depth });
        if (entry.kind === 'folder') walk(entry.id, depth + 1);
      }
    };
    walk(null, 0);

    // Liegt ein Eintrag in einem angehakten Ordner?
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const insideChosen = (entry) => {
      for (let parent = byId.get(entry.parentId); parent; parent = byId.get(parent.parentId)) {
        if (chosen.has(parent.id)) return true;
      }
      return false;
    };

    function render() {
      treeEl.innerHTML = '';
      if (!rows.length) {
        treeEl.innerHTML = '<p class="lk-empty">Noch keine Ordner oder Mitschriften gespeichert.</p>';
        return;
      }
      for (const { entry, depth } of rows) {
        const implied = insideChosen(entry);
        const label = document.createElement('label');
        label.className = 'lk-row' + (implied ? ' is-implied' : '');
        label.style.setProperty('--depth', depth);
        label.innerHTML = '<input type="checkbox">' + ICONS[entry.kind] + '<span class="lk-name"></span>';
        label.querySelector('.lk-name').textContent = entry.name;
        const box = label.querySelector('input');
        box.checked = implied || chosen.has(entry.id);
        box.disabled = implied;
        box.addEventListener('change', () => {
          if (box.checked) chosen.add(entry.id);
          else chosen.delete(entry.id);
          render();   // Inhalt eines (ab)gewählten Ordners neu anzeigen
        });
        treeEl.append(label);
      }
    }
    render();

    return new Promise((resolve) => {
      const finish = (result) => {
        $('link-ok').onclick = null;
        $('link-cancel').onclick = null;
        dialog.oncancel = null;
        dialog.close();
        resolve(result);
      };
      // Nur wirklich gewählte ids, in Baum-Reihenfolge; Inhalt angehakter Ordner nicht doppelt
      $('link-ok').onclick = () => finish(
        rows.map((row) => row.entry).filter((entry) => chosen.has(entry.id) && !insideChosen(entry)).map((entry) => entry.id),
      );
      $('link-cancel').onclick = () => finish(null);
      dialog.oncancel = () => finish(null);   // Esc-Taste
      dialog.showModal();
    });
  }


  /* =========================================================
     2. Verknüpfungen auflösen
     ========================================================= */

  // Für die Anzeige im Kalender-Fenster: [{ id, kind, name, sheetIds }]
  // sheetIds = Blätter, die beim Antippen geöffnet werden
  async function describe(links) {
    const entries = await loadEntries();
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const result = [];
    for (const id of links) {
      const entry = byId.get(id);
      if (!entry) continue;   // inzwischen gelöscht
      const sheetIds = entry.kind === 'sheet' ? [id] : Ordnerbaum.sheetsInside(entries, id).map((sheet) => sheet.id);
      result.push({ id, kind: entry.kind, name: entry.name, sheetIds });
    }
    return result;
  }

  // Alle Blätter aller Verknüpfungen, in Reihenfolge und ohne doppelte
  async function sheetIds(links) {
    const all = (await describe(links)).flatMap((link) => link.sheetIds);
    return [...new Set(all)];
  }

  return { pick, describe, sheetIds, ICONS };
})();

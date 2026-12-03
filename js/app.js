/* =========================================================
   App-Start
   ---------------------------------------------------------
   Kümmert sich um das, was zu keinem bestimmten Bereich
   gehört (Seitenleiste, Umschalten der Bereiche), und startet
   danach die Module.
   Neues Modul später: eigene Datei in js/, in index.html
   einbinden, <section data-module="…"> anlegen und in der
   Seitenleiste ein .nav-item mit gleichem data-module eintragen.
   ========================================================= */

const phoneQuery = window.matchMedia('(max-width: 700px)');

// Am Desktop ist die Seitenleiste anfangs offen, am Handy eingeklappt
if (!phoneQuery.matches) document.body.classList.add('sidebar-open');

// Knopf oben links: ein- bzw. ausklappen
document.getElementById('sidebar-toggle').addEventListener('click', () => {
  document.body.classList.toggle('sidebar-open');
});

// Am Handy klappt die Leiste nach einer Auswahl oder einem Tipp daneben wieder zu
function closeSidebarOnPhone() {
  if (phoneQuery.matches) document.body.classList.remove('sidebar-open');
}
document.getElementById('sidebar-backdrop').addEventListener('click', closeSidebarOnPhone);

// Bereich anzeigen (z. B. "kalender" oder "mitschrift"), alle anderen ausblenden
function showModule(name) {
  document.querySelectorAll('section[data-module]').forEach((section) => {
    section.hidden = section.dataset.module !== name;
  });
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('is-active', item.dataset.module === name);
  });
  if (name !== 'ordner') Ordner.leave();   // "Speichern unter" abbrechen, wenn man woanders hingeht
  if (name === 'mitschrift') Mitschrift.show();
  if (name === 'ordner') Ordner.show();
}

document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    showModule(item.dataset.module);
    closeSidebarOnPhone();
  });
});

// Module starten
Calendar.init();
Diktat.init();

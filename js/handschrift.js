/* =========================================================
   Handschrift-Modul
   ---------------------------------------------------------
   Schreibt Text "von Hand" auf Mitschrift-Blätter.
     1. Schrift laden (Caveat, freie Handschrift-Schrift, fonts/;
        Caveat-Bold.ttf = fette Variante für Überschriften)
     2. Text zerlegen (Überschriften, Stichpunkte, Absätze)
     3. Seiten füllen (Zeilenumbruch, Seitenumbruch)
     4. Buchstaben als Formen (mit leichten Unregelmäßigkeiten)

   Ergebnis sind ganz normale Mitschrift-Blätter. Jeder Buchstabe
   ist ein eigener Eintrag in 'strokes':
     { tool: 'schrift', color, polys: [[x, y, x, y, …], …], box }
   polys = Umrisse des Buchstabens in Blatt-Einheiten.
   Dadurch lässt sich alles wie gewohnt radieren (buchstabenweise),
   rückgängig machen und speichern.

   Text-Format (wie Claude es meistens liefert):
     # Überschrift     ## Zwischenüberschrift     ### kleine Überschrift
     - Stichpunkt      1. nummerierter Punkt      leere Zeile = Abstand
   ========================================================= */

const Handschrift = (() => {

  /* ---------- Einstellungen (in Blatt-Einheiten, A4 = 1000 × 1414) ---------- */
  const PAGE = { width: 1000, height: 1414 };
  const MARGIN = { left: 85, right: 75, top: 95, bottom: 90 };
  const SIZES = { p: 40, h1: 58, h2: 49, h3: 44 };   // Schriftgröße
  const LINE = 1.2;                                  // Zeilenabstand (× Schriftgröße)
  const INDENT = 34;                                 // Einrückung je Stichpunkt-Ebene
  const CURVE_STEP = 2.5;                            // so fein werden Rundungen nachgezeichnet

  const TEXT_COLOR = '#2b2b2e';      // Schwarz (wie der schwarze Stift in der Mitschrift)
  const HEADING_COLOR = '#c4692d';   // Überschriften: gedämpftes Orange

  // Wie locker die Schrift ist – größere Werte = unordentlicher
  const LOOSE = {
    angle: 0.065,       // Neigung je Buchstabe (± Bogenmaß, 0.065 ≈ 4°)
    scale: 0.07,        // Größe je Buchstabe (± 7 %)
    bounce: 0.045,      // auf und ab je Buchstabe (± Anteil der Schriftgröße)
    slope: 0.013,       // Zeile läuft schräg (± Anstieg)
    lineStart: [-3, 9], // Zeilenanfang rückt etwas hin und her (Blatt-Einheiten)
    space: [0.9, 1.35], // Wortabstand (× normales Leerzeichen)
  };

  const FONT_URLS = { regular: 'fonts/Caveat.ttf', bold: 'fonts/Caveat-Bold.ttf' };
  const LIBRARY_URL = 'js/lib/opentype.min.js';

  let fontLoading = null;


  /* =========================================================
     1. Schrift laden (nur beim ersten Mal, dann bleibt sie im Speicher)
     ========================================================= */

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Konnte ' + url + ' nicht laden.'));
      document.head.append(script);
    });
  }

  async function loadFontFile(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Schrift nicht gefunden.');
    return opentype.parse(await response.arrayBuffer());
  }

  // Ergebnis: { regular, bold }
  function loadFonts() {
    if (!fontLoading) {
      fontLoading = (async () => {
        if (!window.opentype) await loadScript(LIBRARY_URL);
        const [regular, bold] = await Promise.all([loadFontFile(FONT_URLS.regular), loadFontFile(FONT_URLS.bold)]);
        return { regular, bold };
      })();
      fontLoading.catch(() => (fontLoading = null));   // beim nächsten Mal neu versuchen
    }
    return fontLoading;
  }


  /* =========================================================
     2. Text zerlegen
     ========================================================= */

  // Markdown-Zeichen entfernen, die man nicht mitschreiben will (**fett**, `code`, [Link](url))
  function cleanInline(text) {
    return text
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,:;!?]|$)/g, '$1$2')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/→|⇒|⟶/g, '->')
      .replace(/←|⇐/g, '<-')
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')   // Emojis
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Text → Liste von Blöcken: { kind: 'h1' | 'h2' | 'h3' | 'p' | 'li' | 'blank', text, level, marker }
  function parse(text) {
    const blocks = [];
    for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
      const line = raw.replace(/\s+$/, '');
      let m;
      if (!line.trim() || /^\s*([-*_])\1{2,}\s*$/.test(line)) blocks.push({ kind: 'blank' });
      else if ((m = line.match(/^\s*(#{1,6})\s+(.*)$/))) {
        blocks.push({ kind: m[1].length === 1 ? 'h1' : m[1].length === 2 ? 'h2' : 'h3', text: cleanInline(m[2]) });
      } else if ((m = line.match(/^(\s*)[-*•–]\s+(.*)$/))) {
        blocks.push({ kind: 'li', level: Math.min(2, Math.floor(m[1].length / 2)), marker: 'dot', text: cleanInline(m[2]) });
      } else if ((m = line.match(/^(\s*)(\d+[.)])\s+(.*)$/))) {
        blocks.push({ kind: 'li', level: Math.min(2, Math.floor(m[1].length / 2)), marker: m[2], text: cleanInline(m[3]) });
      } else {
        blocks.push({ kind: 'p', text: cleanInline(line) });
      }
    }
    // Leere Zeilen am Anfang/Ende und doppelte leere Zeilen weglassen
    return blocks.filter((b, i) => b.kind !== 'blank' || (i > 0 && i < blocks.length - 1 && blocks[i - 1].kind !== 'blank'));
  }


  /* =========================================================
     3. Seiten füllen
     ========================================================= */

  // Zufall mit festem Startwert → derselbe Text sieht jedes Mal gleich aus
  function randomGenerator(seed) {
    let state = seed >>> 0 || 1;
    return (min = 0, max = 1) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return min + ((state >>> 0) / 4294967296) * (max - min);
    };
  }

  // Text → Blätter (Liste von Mitschrift-Blättern ohne id).
  // Überschriften fett und farbig, der Rest in 'color'.
  async function write(text, { color = TEXT_COLOR, headingColor = HEADING_COLOR } = {}) {
    const fonts = await loadFonts();
    const random = randomGenerator(text.length * 7919 + 17);
    const pages = [];
    let strokes = null;
    let y = 0;   // Grundlinie der aktuellen Zeile

    const newPage = () => {
      strokes = [];
      pages.push({ width: PAGE.width, height: PAGE.height, strokes });
      y = MARGIN.top;
    };
    const bottom = PAGE.height - MARGIN.bottom;
    // Passt noch 'height' an Höhe auf die Seite? Sonst neue Seite.
    const room = (height) => {
      if (!strokes || y + height > bottom) newPage();
    };

    const blocks = parse(text);
    let first = true;
    for (let b = 0; b < blocks.length; b++) {
      const block = blocks[b];
      if (block.kind === 'blank') {
        y += SIZES.p * 0.5;
        continue;
      }
      const isHeading = block.kind[0] === 'h';
      const size = SIZES[isHeading ? block.kind : 'p'];
      const lineHeight = size * LINE;
      const font = isHeading ? fonts.bold : fonts.regular;
      const ink = isHeading ? headingColor : color;

      // Überschrift: etwas Abstand davor; nie allein unten auf der Seite –
      // sie bleibt mit direkt folgenden Überschriften und 2 Zeilen Text zusammen
      if (isHeading) {
        if (!first && strokes && y > MARGIN.top) y += size * 0.35;
        let together = lineHeight + SIZES.p * LINE * 2;
        for (let j = b + 1; j < blocks.length && (blocks[j].kind === 'blank' || blocks[j].kind[0] === 'h'); j++) {
          together += blocks[j].kind === 'blank' ? SIZES.p * 0.5 : SIZES[blocks[j].kind] * (LINE + 0.5);
        }
        room(together);
      }
      first = false;

      // Einrückung (Stichpunkte hängen eingerückt)
      let left = MARGIN.left;
      let markerWidth = 0;
      if (block.kind === 'li') {
        left += block.level * INDENT;
        markerWidth = block.marker === 'dot' ? INDENT : font.getAdvanceWidth(block.marker + ' ', size);
      }
      const right = PAGE.width - MARGIN.right;
      const lines = wrap(font, block.text, size, right - left - markerWidth, random);

      lines.forEach((words, i) => {
        room(lineHeight);
        y += lineHeight * (y === MARGIN.top ? 0.75 : 1);   // oben auf einer Seite etwas weniger Abstand
        const slope = random(-LOOSE.slope, LOOSE.slope);   // Zeile läuft leicht schräg
        let x = left + random(...LOOSE.lineStart);

        if (i === 0 && block.kind === 'li') {
          if (block.marker === 'dot') strokes.push(dot(x + 9, y - size * 0.2 + random(-2, 2), size * 0.085, color));
          else glyphs(font, block.marker, x, y, size, slope, x, random, color, strokes);
        }
        x += markerWidth;
        const lineStart = x;
        for (const word of words) {
          x = glyphs(font, word, x, y, size, slope, lineStart, random, ink, strokes);
          x += font.getAdvanceWidth(' ', size) * random(...LOOSE.space);
        }
        // Große Überschriften werden unterstrichen
        if (isHeading && block.kind !== 'h3' && block.text) {   // (nicht bei leerer Überschrift)
          strokes.push(underline(lineStart, x - font.getAdvanceWidth(' ', size), y + size * 0.16, slope, ink, random));
        }
      });
      if (isHeading) y += size * 0.15;
    }
    if (!pages.length) newPage();
    return pages;
  }

  // Wörter auf Zeilen verteilen, die in 'width' passen
  function wrap(font, text, size, width, random) {
    const lines = [];
    let line = [];
    let used = 0;
    const space = font.getAdvanceWidth(' ', size) * 1.05;
    for (const word of text.split(' ').filter(Boolean)) {
      const w = font.getAdvanceWidth(word, size);
      if (line.length && used + space + w > width * random(0.97, 1)) {
        lines.push(line);
        line = [];
        used = 0;
      }
      used += (line.length ? space : 0) + w;
      line.push(word);
    }
    if (line.length) lines.push(line);
    return lines.length ? lines : [['']];
  }


  /* =========================================================
     4. Buchstaben als Formen
     ========================================================= */

  // Ein Wort schreiben. Jeder Buchstabe wird ein kleines bisschen anders
  // (Höhe, Größe, Neigung), damit es nicht nach Computer aussieht.
  // Ergebnis: x-Position hinter dem Wort.
  function glyphs(font, text, x, y, size, slope, lineStart, random, color, strokes) {
    let end = x;
    font.forEachGlyph(text, x, y, size, { kerning: true }, (glyph, gx, gy) => {
      const advance = (glyph.advanceWidth || 0) * (size / font.unitsPerEm);
      end = gx + advance;
      if (!glyph.index) return;                       // Zeichen fehlt in der Schrift
      const path = glyph.getPath(gx, gy, size);
      if (!path.commands.length) return;              // Leerzeichen

      const angle = random(-LOOSE.angle, LOOSE.angle);
      const scale = random(1 - LOOSE.scale, 1 + LOOSE.scale);
      const dy = random(-LOOSE.bounce, LOOSE.bounce) * size + (gx - lineStart) * slope;
      const cx = gx + advance / 2;
      const cy = gy - size * 0.3;
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;
      const move = (px, py) => [
        Math.round((cx + (px - cx) * cos - (py - cy) * sin) * 10) / 10,
        Math.round((cy + dy + (px - cx) * sin + (py - cy) * cos) * 10) / 10,
      ];
      const polys = outline(path.commands, move);
      if (polys.length) strokes.push(shape(polys, color));
    });
    return end;
  }

  // Umriss-Befehle (Linie, Kurve) → Liste von Punkt-Listen
  function outline(commands, move) {
    const polys = [];
    let poly = null;
    let px = 0;
    let py = 0;
    const add = (x, y) => {
      const [tx, ty] = move(x, y);
      poly.push(tx, ty);
      px = x;
      py = y;
    };
    for (const c of commands) {
      if (c.type === 'M') {
        poly = [];
        polys.push(poly);
        add(c.x, c.y);
      } else if (c.type === 'L') {
        add(c.x, c.y);
      } else if (c.type === 'Q' || c.type === 'C') {
        const length = Math.hypot(c.x - px, c.y - py) + Math.hypot(c.x1 - px, c.y1 - py);
        const steps = Math.min(16, Math.max(2, Math.ceil(length / CURVE_STEP)));
        const [x0, y0] = [px, py];
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const u = 1 - t;
          if (c.type === 'Q') {
            add(u * u * x0 + 2 * u * t * c.x1 + t * t * c.x, u * u * y0 + 2 * u * t * c.y1 + t * t * c.y);
          } else {
            add(
              u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
              u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
            );
          }
        }
      }
    }
    return polys.filter((p) => p.length >= 6);
  }

  // Ein Buchstabe als Mitschrift-Eintrag (mit Rahmen fürs Radieren und Neumalen)
  function shape(polys, color) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i += 2) {
        minX = Math.min(minX, poly[i]);
        maxX = Math.max(maxX, poly[i]);
        minY = Math.min(minY, poly[i + 1]);
        maxY = Math.max(maxY, poly[i + 1]);
      }
    }
    return { tool: 'schrift', color, polys, box: { minX: minX - 1, minY: minY - 1, maxX: maxX + 1, maxY: maxY + 1 } };
  }

  // Aufzählungspunkt: ein getippter Kugelschreiber-Punkt (ganz normaler Strich)
  function dot(x, y, radius, color) {
    const stroke = { tool: 'kugelschreiber', color, width: radius * 2, pressure: false, points: [{ x, y, p: 0.5 }] };
    stroke.box = { minX: x - radius - 1, minY: y - radius - 1, maxX: x + radius + 1, maxY: y + radius + 1 };
    return stroke;
  }

  // Unterstrich unter einer Überschrift: ein leicht welliger Kugelschreiber-Strich
  function underline(x1, x2, y, slope, color, random) {
    const points = [];
    const steps = Math.max(2, Math.round((x2 - x1) / 40));
    for (let i = 0; i <= steps; i++) {
      const x = x1 + ((x2 - x1) * i) / steps;
      points.push({ x, y: y + (x - x1) * slope + random(-1.2, 1.2), p: 0.5 });
    }
    const width = 3.4;
    const ys = points.map((p) => p.y);
    return {
      tool: 'kugelschreiber', color, width, pressure: false, points,
      box: { minX: x1 - 3, minY: Math.min(...ys) - 3, maxX: x2 + 3, maxY: Math.max(...ys) + 3 },
    };
  }

  return { write };
})();

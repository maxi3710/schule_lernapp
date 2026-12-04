/* =========================================================
   Aufnahme-Worklet
   ---------------------------------------------------------
   Läuft im Audio-Thread des Browsers und reicht die rohen
   Mikrofon-Werte (Zahlen von -1 bis 1) in Paketen an
   js/diktat.js weiter. Mehr macht es nicht.
   ========================================================= */

class Aufnahme extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(4096);   // ca. 0,1 Sekunden pro Paket
    this.filled = 0;
  }

  process(inputs) {
    const channels = inputs[0];
    if (channels && channels.length) {
      const length = channels[0].length;
      for (let i = 0; i < length; i++) {
        // Stereo → Mono: Mittelwert der Kanäle
        let sum = 0;
        for (const channel of channels) sum += channel[i];
        this.buffer[this.filled++] = sum / channels.length;
        if (this.filled === this.buffer.length) {
          this.port.postMessage(this.buffer.slice());
          this.filled = 0;
        }
      }
    }
    return true;   // weiterlaufen, bis die Aufnahme beendet wird
  }
}

registerProcessor('aufnahme', Aufnahme);

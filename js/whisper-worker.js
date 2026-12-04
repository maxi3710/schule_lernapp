/* =========================================================
   Whisper-Worker (Spracherkennung)
   ---------------------------------------------------------
   Läuft in einem eigenen Hintergrund-Thread (Web Worker), damit
   die App flüssig bleibt, während Whisper rechnet.
   Bibliothek: transformers.js (per CDN). Das Modell wird beim
   ersten Mal von Hugging Face geladen und danach vom Browser
   zwischengespeichert – kein Konto, kein Schlüssel, keine Kosten.

   Nachrichten an den Worker:
     { type: 'load', quality: 'schnell' | 'genau' }
     { type: 'transcribe', id, session, audio: Float32Array (16 kHz, mono) }
   Antworten:
     { type: 'loading' }                 Modell wird (neu) geladen
     { type: 'progress', percent }       … so weit ist der Download
     { type: 'ready', device }           'webgpu' (Grafikchip) oder 'wasm' (Prozessor)
     { type: 'result', id, session, text }
     { type: 'error', id?, session?, message }
   ========================================================= */

import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';

env.allowLocalModels = false;   // Modelle immer von Hugging Face (danach aus dem Browser-Speicher)
// Mehrere Rechenkerne gleichzeitig (geht nur mit Cross-Origin-Isolation, siehe sw.js).
// Einer bleibt frei, damit die App (z. B. Schreiben in der Mitschrift) flüssig bleibt.
if (self.crossOriginIsolated) env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1));

const MODELS = {
  schnell: 'onnx-community/whisper-base',    // ca. 80 MB (Prozessor) bzw. 200 MB (Grafikchip)
  genau: 'onnx-community/whisper-small',     // ca. 250 MB bzw. 600 MB – besser, aber langsamer
};

let asr = null;          // die geladene Spracherkennung
let loadedQuality = null;
let device = null;       // womit sie rechnet: 'webgpu' oder 'wasm'

// Safari und alle Browser auf iPad/iPhone (WebKit): WebGPU ist dort neu und mit Whisper
// nicht erprobt (andere melden leeren Text) → dort zuerst der Prozessor
const WEBKIT = /AppleWebKit/.test(navigator.userAgent) && !/Chrome\/|Chromium\//.test(navigator.userAgent);

const post = (message) => self.postMessage(message);

// Gibt es einen nutzbaren Grafikchip (WebGPU)? Der rechnet viel schneller.
async function hasWebGPU() {
  try {
    return Boolean(navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

// Fortschritt über alle Dateien des Modells zusammenzählen → ein Prozentwert
function progressTracker() {
  const files = new Map();
  return (info) => {
    if (info.status !== 'progress' || !info.total) return;
    files.set(info.file, info);
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    post({ type: 'progress', percent: Math.round((loaded / total) * 100) });
  };
}

// Modell laden. Grafikchip (schneller) oder Prozessor (kleinere, "quantisierte" Dateien);
// onlyCPU = nur den Prozessor versuchen
async function load(quality, onlyCPU = false) {
  if (asr && loadedQuality === quality && !(onlyCPU && device === 'webgpu')) return;
  post({ type: 'loading' });
  if (asr) {
    await asr.dispose();
    asr = null;
  }
  const gpu = ['webgpu', { encoder_model: 'fp32', decoder_model_merged: 'q4' }];
  const cpu = ['wasm', 'q8'];
  let attempts;
  if (onlyCPU || !(await hasWebGPU())) attempts = [cpu];
  else attempts = WEBKIT ? [cpu, gpu] : [gpu, cpu];

  let lastError = null;
  for (const [tryDevice, dtype] of attempts) {
    try {
      asr = await pipeline('automatic-speech-recognition', MODELS[quality], {
        device: tryDevice,
        dtype,
        progress_callback: progressTracker(),
      });
      loadedQuality = quality;
      device = tryDevice;
      post({ type: 'ready', device });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function transcribe(audio) {
  const output = await asr(audio, { language: 'german', task: 'transcribe' });
  return output.text.trim();
}

// Mittlere Lautstärke – deutlich hörbar? (Abschnitte kommen schon verstärkt an)
function audible(audio) {
  let sum = 0;
  for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i];
  return Math.sqrt(sum / Math.max(1, audio.length)) > 0.01;
}

// Nachrichten streng der Reihe nach abarbeiten (nie zwei Erkennungen gleichzeitig –
// das wäre nicht schneller, würde aber doppelt Speicher brauchen)
let queue = Promise.resolve();

self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};

async function handle(data) {
  try {
    if (data.type === 'load') await load(data.quality);
    if (data.type === 'transcribe') {
      if (!asr) throw new Error('Spracherkennung ist nicht geladen.');
      let text = await transcribe(data.audio);
      // Grafikchip liefert keinen Text, obwohl deutlich etwas zu hören ist?
      // → auf den Prozessor wechseln und den Abschnitt noch einmal erkennen
      if (!text && device === 'webgpu' && audible(data.audio)) {
        try {
          await load(loadedQuality, true);
        } catch {
          await load(loadedQuality);   // Prozessor geht nicht → zurück zum Grafikchip
        }
        text = await transcribe(data.audio);
      }
      post({ type: 'result', id: data.id, session: data.session, text });
    }
  } catch (error) {
    const message = String(error?.message ?? error);
    post({ type: 'error', id: data.id, session: data.session, message });
    // Kein Modell mehr geladen (z. B. Wechsel ging schief) → die App lädt es beim nächsten Versuch neu
    if (data.id !== undefined && !asr) post({ type: 'error', message });
  }
}

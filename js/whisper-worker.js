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
     { type: 'transcribe', id, audio: Float32Array (16 kHz, mono) }
   Antworten:
     { type: 'progress', percent }       Modell wird geladen
     { type: 'ready', device }           'webgpu' (Grafikchip) oder 'wasm' (Prozessor)
     { type: 'result', id, text }
     { type: 'error', id?, message }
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

async function load(quality) {
  if (asr && loadedQuality === quality) return;
  if (asr) {
    await asr.dispose();
    asr = null;
  }
  // Zuerst Grafikchip versuchen, sonst Prozessor (kleinere, "quantisierte" Dateien)
  const attempts = (await hasWebGPU())
    ? [['webgpu', { encoder_model: 'fp32', decoder_model_merged: 'q4' }], ['wasm', 'q8']]
    : [['wasm', 'q8']];
  let lastError = null;
  for (const [device, dtype] of attempts) {
    try {
      asr = await pipeline('automatic-speech-recognition', MODELS[quality], {
        device,
        dtype,
        progress_callback: progressTracker(),
      });
      loadedQuality = quality;
      post({ type: 'ready', device });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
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
      const output = await asr(data.audio, { language: 'german', task: 'transcribe' });
      post({ type: 'result', id: data.id, text: output.text.trim() });
    }
  } catch (error) {
    post({ type: 'error', id: data.id, message: String(error && error.message ? error.message : error) });
  }
}

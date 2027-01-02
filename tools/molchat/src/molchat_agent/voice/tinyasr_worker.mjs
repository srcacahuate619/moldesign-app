// Persistent local TinyASR WebAssembly worker for MolChat (stdin/stdout JSONL).
// Supports both one-shot WAV transcription and stateful low-latency live streaming
// sessions (tinyasr_session_new / push / finish / free). Runs 100% offline with
// zero external npm dependencies.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
function getArg(flag, fallback = "") {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

const modelDir = getArg("--model-dir", "");
const beam = Math.max(1, Math.min(8, parseInt(getArg("--beam", "4"), 10) || 4));
const MAX_SESSIONS = 8;
const SESSION_IDLE_MS = 180_000;
const MAX_STREAM_SAMPLES = 16000 * 120; // 120 s (~7.6 MB Float32) full-context finish buffer cap

if (!modelDir) {
  process.stderr.write("tinyasr_worker: missing --model-dir\n");
  process.exit(2);
}

function readMaybeGz(filePath) {
  const raw = fs.readFileSync(filePath);
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return zlib.gunzipSync(raw);
  }
  return raw;
}

function decodePcm16LeToFloat32(buf) {
  const totalSamples = Math.floor(buf.length / 2);
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    out[i] = buf.readInt16LE(i * 2) / 32768.0;
  }
  return out;
}

function decodeWavToMono16k(buf) {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("invalid WAV header");
  }
  let off = 12;
  let audioFormat = 1;
  let sampleRate = 16000;
  let channels = 1;
  let bits = 16;
  let dataStart = -1;
  let dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === "fmt " && off + 24 <= buf.length) {
      audioFormat = buf.readUInt16LE(off + 8);
      channels = buf.readUInt16LE(off + 10);
      sampleRate = buf.readUInt32LE(off + 12);
      bits = buf.readUInt16LE(off + 22);
    } else if (id === "data") {
      dataStart = off + 8;
      dataLen = Math.min(sz, buf.length - dataStart);
      break;
    }
    off += 8 + sz + (sz % 2);
  }
  if (dataStart < 0 || audioFormat !== 1 || bits !== 16 || channels < 1) {
    throw new Error(`unsupported WAV format (fmt=${audioFormat}, ch=${channels}, bits=${bits})`);
  }
  const frameBytes = channels * 2;
  const totalFrames = Math.floor(dataLen / frameBytes);
  const mono = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      sum += buf.readInt16LE(dataStart + i * frameBytes + c * 2) / 32768.0;
    }
    mono[i] = sum / channels;
  }
  if (sampleRate === 16000) {
    return mono;
  }
  // Linear resample fallback when an audio client sends non-16kHz PCM WAV
  const targetLen = Math.max(1, Math.round((mono.length * 16000) / sampleRate));
  const out = new Float32Array(targetLen);
  const ratio = mono.length / targetLen;
  for (let i = 0; i < targetLen; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = mono[Math.min(idx, mono.length - 1)];
    const s1 = mono[Math.min(idx + 1, mono.length - 1)];
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

function loadWasmBytes(dir) {
  const relaxed = path.join(dir, "tinyasr-relaxed.wasm");
  const base = path.join(dir, "tinyasr.wasm");
  if (fs.existsSync(relaxed)) {
    const buf = fs.readFileSync(relaxed);
    if (WebAssembly.validate(buf)) return buf;
  }
  if (fs.existsSync(base)) {
    return fs.readFileSync(base);
  }
  throw new Error("missing tinyasr-relaxed.wasm / tinyasr.wasm in model directory");
}

function firstExisting(dir, names) {
  for (const name of names) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  throw new Error(`missing required TinyASR file (${names.join(" or ")})`);
}

const wasmBuf = loadWasmBytes(modelDir);
const modelPath = firstExisting(modelDir, ["en-es-it-pt.tzf.gz", "en-es-it-pt.tzf"]);
const vadPath = firstExisting(modelDir, ["silero_vad.onnx.gz", "silero_vad.onnx"]);

const inst = new WebAssembly.Instance(new WebAssembly.Module(wasmBuf), {
  env: { now: () => performance.now() / 1000.0 },
});
const x = inst.exports;
const MEM = x.memory;
const dec = new TextDecoder("utf-8");
const enc = new TextEncoder();

const mem = () => new Uint8Array(MEM.buffer);
function readCStr(p) {
  if (!p) return "";
  const m = mem();
  let end = p;
  while (m[end]) end++;
  return dec.decode(m.subarray(p, end));
}
function putBytes(bytes) {
  const p = x.tinyasr_alloc(bytes.length);
  mem().set(bytes, p);
  return [p, bytes.length];
}
function putCStr(s) {
  return putBytes(enc.encode(s + "\0"));
}
function freeBuf([p, n]) {
  x.tinyasr_dealloc(p, n);
}

const tLoad = performance.now();
const asrBytes = readMaybeGz(modelPath);
const vadBytes = readMaybeGz(vadPath);
const aPtr = putBytes(asrBytes);
const vPtr = putBytes(vadBytes);
const errPtr = x.tinyasr_alloc(512);
mem()[errPtr] = 0;
const modelHandle = x.tinyasr_load(aPtr[0], aPtr[1], vPtr[0], vPtr[1], errPtr, 512);
freeBuf(aPtr);
freeBuf(vPtr);
const loadErr = readCStr(errPtr);
x.tinyasr_dealloc(errPtr, 512);
if (!modelHandle) {
  process.stderr.write(`tinyasr_load failed: ${loadErr}\n`);
  process.exit(1);
}
const loadMs = Math.round(performance.now() - tLoad);

function joinWords(words) {
  let text = "";
  for (const w of words) {
    if (!w || !w.text) continue;
    if (w.text === "\n" || w.text === "\n\n") {
      text += w.text;
    } else if (!text || text.endsWith("\n")) {
      text += w.text;
    } else if (w.join) {
      text += w.text;
    } else {
      text += " " + w.text;
    }
  }
  return text.trim();
}

function transcribePcm(pcm, lang, reqBeam) {
  const lPtr = putCStr(lang || "es");
  const ePtr = x.tinyasr_alloc(512);
  mem()[ePtr] = 0;
  const f = x.tinyasr_file_new(modelHandle, lPtr[0], reqBeam || beam, ePtr, 512);
  const createErr = readCStr(ePtr);
  freeBuf(lPtr);
  x.tinyasr_dealloc(ePtr, 512);
  if (!f) throw new Error(`tinyasr_file_new failed: ${createErr}`);

  const words = [];
  const drain = () => {
    for (let r; (r = x.tinyasr_file_next(f)); ) {
      const parsed = JSON.parse(readCStr(r));
      for (const w of parsed) words.push(w);
    }
  };
  try {
    for (let off = 0; off < pcm.length; off += 80000) {
      const chunk = pcm.subarray(off, Math.min(off + 80000, pcm.length));
      const p = x.tinyasr_alloc(chunk.length * 4);
      new Float32Array(MEM.buffer, p, chunk.length).set(chunk);
      x.tinyasr_file_push(f, p, chunk.length);
      x.tinyasr_dealloc(p, chunk.length * 4);
      drain();
    }
    x.tinyasr_file_finish(f);
    drain();
  } finally {
    x.tinyasr_file_free(f);
  }
  return joinWords(words);
}

// ---- Stateful live streaming sessions ----
const sessions = new Map();

function freeSession(sessionId) {
  const sess = sessions.get(sessionId);
  if (!sess) return false;
  sessions.delete(sessionId);
  if (sess.handle) {
    try {
      x.tinyasr_session_free(sess.handle);
    } catch {
      // ignore double-free guards on shutdown
    }
    sess.handle = 0;
  }
  return true;
}

function pruneIdleSessions() {
  const now = performance.now();
  for (const [sid, sess] of sessions.entries()) {
    if (now - sess.lastUsedMs > SESSION_IDLE_MS) {
      freeSession(sid);
    }
  }
  while (sessions.size >= MAX_SESSIONS) {
    let oldestKey = null;
    let oldestTime = Infinity;
    for (const [sid, sess] of sessions.entries()) {
      if (sess.lastUsedMs < oldestTime) {
        oldestTime = sess.lastUsedMs;
        oldestKey = sid;
      }
    }
    if (oldestKey === null) break;
    freeSession(oldestKey);
  }
}

function applySessionEvents(sess, rawJson) {
  if (!rawJson) return;
  let events;
  try {
    events = JSON.parse(rawJson);
  } catch {
    return;
  }
  if (!Array.isArray(events)) return;
  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    if (ev.type === "commit" && Array.isArray(ev.words)) {
      sess.committedWords.push(...ev.words);
      sess.openWords = [];
      sess.tailWords = [];
    } else if (ev.type === "replace" && Array.isArray(ev.words)) {
      sess.committedWords = [...ev.words];
      sess.openWords = [];
      sess.tailWords = [];
    } else if (ev.type === "partial") {
      sess.openWords = Array.isArray(ev.open) ? ev.open : [];
      sess.tailWords = Array.isArray(ev.tail) ? ev.tail : [];
    }
  }
}

function sessionSnapshot(sess) {
  const committed = joinWords(sess.committedWords);
  const live = [...sess.openWords, ...sess.tailWords];
  const partial = joinWords(live);
  const text = joinWords([...sess.committedWords, ...live]);
  return { committed, partial, text };
}

function startSession(sessionId, lang, reqBeam) {
  if (!sessionId) throw new Error("missing session_id");
  if (sessions.has(sessionId)) freeSession(sessionId);
  pruneIdleSessions();
  const lPtr = putCStr(lang || "es");
  const ePtr = x.tinyasr_alloc(512);
  mem()[ePtr] = 0;
  const handle = x.tinyasr_session_new(
    modelHandle,
    lPtr[0],
    x.tinyasr_clock(),
    reqBeam || beam,
    0,
    ePtr,
    512,
  );
  const createErr = readCStr(ePtr);
  freeBuf(lPtr);
  x.tinyasr_dealloc(ePtr, 512);
  if (!handle) throw new Error(`tinyasr_session_new failed: ${createErr}`);
  sessions.set(sessionId, {
    handle,
    lang: lang || "es",
    beam: reqBeam || beam,
    committedWords: [],
    openWords: [],
    tailWords: [],
    audioChunks: [],
    totalSamples: 0,
    lastUsedMs: performance.now(),
  });
}

function pushSessionAudio(sessionId, pcm) {
  const sess = sessions.get(sessionId);
  if (!sess || !sess.handle) throw new Error(`unknown session_id: ${sessionId}`);
  sess.lastUsedMs = performance.now();
  if (pcm && pcm.length > 0) {
    if (sess.totalSamples + pcm.length <= MAX_STREAM_SAMPLES) {
      sess.audioChunks.push(pcm);
    }
    sess.totalSamples += pcm.length;
    // Push in <= 16000-sample (1 s) slices so VAD and incremental decoding stay smooth
    for (let off = 0; off < pcm.length; off += 16000) {
      const slice = pcm.subarray(off, Math.min(off + 16000, pcm.length));
      const p = x.tinyasr_alloc(slice.length * 4);
      new Float32Array(MEM.buffer, p, slice.length).set(slice);
      const rawJson = readCStr(x.tinyasr_session_push(sess.handle, p, slice.length));
      x.tinyasr_dealloc(p, slice.length * 4);
      applySessionEvents(sess, rawJson);
    }
  }
  return sessionSnapshot(sess);
}

function finishSession(sessionId, trailingPcm) {
  const sess = sessions.get(sessionId);
  if (!sess || !sess.handle) throw new Error(`unknown session_id: ${sessionId}`);
  try {
    if (trailingPcm && trailingPcm.length > 0) {
      if (sess.totalSamples + trailingPcm.length <= MAX_STREAM_SAMPLES) {
        sess.audioChunks.push(trailingPcm);
      }
      sess.totalSamples += trailingPcm.length;
    }
    // Full-context re-decode on Stop eliminates causal streaming truncation/glitches (~90-120 ms)
    if (sess.audioChunks.length > 0 && sess.totalSamples <= MAX_STREAM_SAMPLES) {
      const fullPcm = new Float32Array(sess.totalSamples);
      let off = 0;
      for (const ch of sess.audioChunks) {
        fullPcm.set(ch, off);
        off += ch.length;
      }
      const fullText = transcribePcm(fullPcm, sess.lang, sess.beam);
      if (fullText) {
        return { committed: fullText, partial: "", text: fullText };
      }
    }
    if (trailingPcm && trailingPcm.length > 0) {
      pushSessionAudio(sessionId, trailingPcm);
    }
    const rawJson = readCStr(x.tinyasr_session_finish(sess.handle));
    applySessionEvents(sess, rawJson);
    return sessionSnapshot(sess);
  } finally {
    freeSession(sessionId);
  }
}

function decodeRequestAudio(req) {
  if (req.pcm_i16_b64) {
    const raw = Buffer.from(req.pcm_i16_b64, "base64");
    return decodePcm16LeToFloat32(raw);
  }
  if (req.wav_b64) {
    const wavBuf = Buffer.from(req.wav_b64, "base64");
    return decodeWavToMono16k(wavBuf);
  }
  return new Float32Array(0);
}

// Signal readiness to Python host
process.stdout.write(JSON.stringify({ ready: true, load_ms: loadMs, beam, streaming: true }) + "\n");

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (err) {
    process.stdout.write(JSON.stringify({ id: null, error: `invalid json: ${err.message}` }) + "\n");
    return;
  }
  const id = req.id ?? null;
  const op = req.op || "transcribe";
  try {
    const t0 = performance.now();
    if (op === "session_start") {
      startSession(req.session_id, req.lang || "es", req.beam || beam);
      const elapsedMs = Number((performance.now() - t0).toFixed(1));
      process.stdout.write(JSON.stringify({ id, session_id: req.session_id, ok: true, elapsed_ms: elapsedMs }) + "\n");
    } else if (op === "session_push") {
      const pcm = decodeRequestAudio(req);
      const snap = pushSessionAudio(req.session_id, pcm);
      const elapsedMs = Number((performance.now() - t0).toFixed(1));
      process.stdout.write(JSON.stringify({ id, session_id: req.session_id, ...snap, elapsed_ms: elapsedMs }) + "\n");
    } else if (op === "session_finish") {
      const pcm = decodeRequestAudio(req);
      const snap = finishSession(req.session_id, pcm);
      const elapsedMs = Number((performance.now() - t0).toFixed(1));
      process.stdout.write(JSON.stringify({ id, session_id: req.session_id, ...snap, done: true, elapsed_ms: elapsedMs }) + "\n");
    } else if (op === "session_cancel") {
      const cancelled = freeSession(req.session_id);
      process.stdout.write(JSON.stringify({ id, session_id: req.session_id, cancelled }) + "\n");
    } else {
      const wavBuf = Buffer.from(req.wav_b64 || "", "base64");
      const pcm = decodeWavToMono16k(wavBuf);
      const text = transcribePcm(pcm, req.lang || "es", req.beam || beam);
      const elapsedMs = Number((performance.now() - t0).toFixed(1));
      process.stdout.write(JSON.stringify({ id, text, elapsed_ms: elapsedMs }) + "\n");
    }
  } catch (err) {
    process.stdout.write(JSON.stringify({ id, error: String(err?.message || err) }) + "\n");
  }
});

rl.on("close", () => {
  for (const sid of [...sessions.keys()]) freeSession(sid);
  x.tinyasr_free(modelHandle);
  process.exit(0);
});

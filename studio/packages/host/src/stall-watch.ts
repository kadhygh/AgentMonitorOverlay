import { Worker } from "node:worker_threads";

// What the Host is doing while its event loop is held (R4-11, 2026-12-08): 「Host stalled」 is only written once it goes on,
// so a colleague's Host that never did, until it was ended, left nothing in host.log. A second thread counts the main
// one's beats; when none came for a while it writes where the main thread is: the functions running, through the
// inspector, which also stops a thread that never goes back to its event loop. Nothing is asked of it until then.

const WORKER = String.raw`
const { workerData } = require("node:worker_threads");
const { writeSync } = require("node:fs");
const { Session } = require("node:inspector");
const beat = new Int32Array(workerData.beat);
const say = (text) => { try { writeSync(1, new Date().toLocaleString("sv-SE") + " " + text + "\n"); } catch {} };
// The main thread is stopped only between "paused" and the disconnect, which lets it go on.
const where = () => new Promise((done) => {
  const s = new Session();
  const files = new Map();
  let over = false;
  const end = (text) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    try { s.disconnect(); } catch {}
    done(text);
  };
  const timer = setTimeout(() => end("no JavaScript running (a system call or a child process it waits for)"), 5000);
  try {
    s.connectToMainThread();
    s.on("Debugger.scriptParsed", (m) => files.set(m.params.scriptId, m.params.url));
    s.on("Debugger.paused", (m) => {
      let text = "?";
      try {
        text = m.params.callFrames.slice(0, 12).map((f) => (f.functionName || "(anonymous)") + " " + String(files.get(f.location.scriptId) || "").split(/[\\/]/).slice(-3).join("/") + ":" + (f.location.lineNumber + 1)).join(" < ");
      } catch {}
      end(text);
    });
    s.post("Debugger.enable");
    s.post("Debugger.pause");
  } catch (err) {
    end("unknown: " + err);
  }
});
let last = -1;
let still = 0;
// Counted in ticks of this thread, not by the clock: after the computer slept, both threads wake together.
setInterval(() => {
  const now = Atomics.load(beat, 0);
  if (now !== last) { last = now; still = 0; return; }
  still++;
  const seconds = still;
  if (workerData.after.includes(seconds)) where().then((text) => say("Host has been held for " + seconds + " s, in: " + text));
}, 1000);
`;

/** Starts the watch; the returned function is the main thread's beat, to call from a timer. `afterSeconds`: when a held loop gets its lines. */
export function watchStalls({ afterSeconds = [15, 60, 300] }: { afterSeconds?: number[] } = {}): () => void {
  const beat = new Int32Array(new SharedArrayBuffer(4));
  try {
    const worker = new Worker(WORKER, { eval: true, execArgv: [], workerData: { beat: beat.buffer, after: afterSeconds }, resourceLimits: { maxOldGenerationSizeMb: 32 } });
    // Only a watch: without it the Host runs as before.
    worker.on("error", (err) => console.log(`stall watch off: ${String(err)}`));
    worker.unref();
  } catch (err) {
    console.log(`stall watch off: ${String(err)}`);
  }
  return () => void Atomics.add(beat, 0, 1);
}

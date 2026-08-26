import { sendArtDmx, sendArtSync } from "./artnet.js";

// The ZQ817SA falls back to its built-in standalone program — the red the
// physical button selects — as soon as the Art-Net stream stops arriving. A
// one-shot burst therefore only shows the requested colour for a moment. Real
// consoles never stop transmitting: they resend the current frame continuously
// so the node keeps treating the DMX source as alive. This module does the
// same, holding whatever was last set until something replaces it.
const numberFromEnv = (name, fallback, min, max) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
};

// 25 Hz is smooth to the eye and still 25x faster than the ~1 Hz the controller
// needs to consider the source alive, while sending 17% fewer packets than 30.
const REFRESH_HZ = numberFromEnv("ARTNET_REFRESH_HZ", 25, 1, 60);
const INTERVAL = Math.min(1000, Math.max(10, Math.round(1000 / REFRESH_HZ)));
// A four-universe zone means four packets back to back every refresh. Cheap
// Art-Net firmware drops the tail of such a burst, which shows up as one section
// of the strip holding a stale colour, so the universes are spaced out slightly.
const UNIVERSE_GAP_MS = numberFromEnv("ARTNET_UNIVERSE_GAP_MS", 2, 0, 100);
// Resend an unchanged universe at least this often; 1 means every refresh.
// Raising it thins the stream further if pacing alone is not enough.
const RESEND_EVERY = numberFromEnv("ARTNET_RESEND_EVERY", 1, 1, 100);

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export class ArtNetStream {
  #frames = new Map();
  #stats = new Map();
  #timer;
  #inFlight;
  #resolveTargets;

  /** @param resolveTargets called per tick so configuration errors stay live. */
  constructor(resolveTargets) {
    this.#resolveTargets = resolveTargets;
    this.lastError = null;
    this.lastSentAt = 0;
  }

  get refreshHz() {
    return Math.round(1000 / INTERVAL);
  }

  get pacing() {
    return { refreshHz: this.refreshHz, universeGapMs: UNIVERSE_GAP_MS, resendEvery: RESEND_EVERY };
  }

  /** Which universes are currently being held on air. */
  get holding() {
    return [...this.#frames.values()].map(({ universe, physical, label }) => ({ universe, physical, label }));
  }

  /**
   * Per-universe transmission counters. A universe whose count stops climbing is
   * not reaching the controller because the bridge stopped sending it — which
   * separates a bridge problem from a controller problem without a multimeter.
   */
  get stats() {
    return [...this.#frames.entries()].map(([key, { universe, physical, label }]) => ({
      universe,
      physical,
      label,
      sent: this.#stats.get(key)?.sent ?? 0,
      lastSentAt: this.#stats.get(key)?.lastSentAt ?? 0,
    }));
  }

  /**
   * Replace the frame held for one universe/port and keep resending it.
   * Resolves once the new frame has gone out at least once, so an HTTP caller
   * only sees success after the controller has actually been addressed.
   */
  async set({ universe, physical = 0, data, label }) {
    this.#store({ universe, physical, data, label });
    await this.#flush();
  }

  /**
   * Swap in the complete set of frames belonging to one label — a zone spans
   * several universes, and shrinking its pixel count must retire the universes
   * it no longer covers instead of leaving them streaming stale colour.
   */
  async replace(label, frames, physical = 0) {
    const wanted = new Set();
    for (const { universe, data } of frames) {
      wanted.add(`${universe}:${physical}`);
      this.#store({ universe, physical, data, label });
    }
    for (const [key, frame] of this.#frames) {
      if (frame.label === label && !wanted.has(key)) this.#frames.delete(key);
    }
    await this.#flush();
  }

  /** Stop refreshing one universe/port, everything held for a label, or all of it. */
  clear({ universe, physical = 0, label } = {}) {
    if (label !== undefined) {
      for (const [key, frame] of this.#frames) if (frame.label === label) this.#frames.delete(key);
    } else if (universe === undefined) {
      this.#frames.clear();
    } else {
      this.#frames.delete(`${universe}:${physical}`);
    }
    if (this.#frames.size === 0) this.stop();
  }

  stop() {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #store({ universe, physical, data, label }) {
    this.#frames.set(`${universe}:${physical}`, {
      universe,
      physical,
      label,
      data,
      // A changed frame always goes out on the next send, whatever the thinning.
      dirty: true,
      skipped: 0,
    });
  }

  /**
   * Put the current frames on air now. Resolves once they have gone out at
   * least once, so an HTTP caller only sees success after the controller has
   * actually been addressed.
   */
  async #flush() {
    if (this.#frames.size > 0) this.#start();
    // Wait out any refresh already in flight so this really transmits.
    if (this.#inFlight) await this.#inFlight.catch(() => {});
    await this.#send();
    if (this.lastError) throw this.lastError;
  }

  #start() {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      // Skip a beat rather than queueing sends if one is still in flight; a
      // late frame is worth less than a steady stream.
      if (!this.#inFlight) void this.#send().catch(() => {});
    }, INTERVAL);
  }

  #send() {
    this.#inFlight = (async () => {
      try {
        if (this.#frames.size === 0) return;
        const hosts = this.#resolveTargets();
        // Walk the keys, not a snapshot of the frame objects: a colour change
        // partway through a burst replaces those objects, and holding the stale
        // ones would drop the universes later in the burst — which shows up on
        // the strip as one section lagging behind the others.
        const keys = [...this.#frames.keys()];
        let sent = 0;
        for (const [index, key] of keys.entries()) {
          const frame = this.#frames.get(key);
          if (!frame) continue;
          if (!frame.dirty && frame.skipped + 1 < RESEND_EVERY) {
            frame.skipped += 1;
            continue;
          }
          await sendArtDmx({ hosts, universe: frame.universe, physical: frame.physical, data: frame.data });
          frame.dirty = false;
          frame.skipped = 0;
          const stat = this.#stats.get(key) ?? { sent: 0, lastSentAt: 0 };
          stat.sent += 1;
          stat.lastSentAt = Date.now();
          this.#stats.set(key, stat);
          sent += 1;
          if (UNIVERSE_GAP_MS > 0 && index < keys.length - 1) await sleep(UNIVERSE_GAP_MS);
        }
        if (sent > 0) await sendArtSync({ hosts });
        this.lastError = null;
        this.lastSentAt = Date.now();
      } catch (error) {
        this.lastError = error;
      } finally {
        this.#inFlight = undefined;
      }
    })();
    return this.#inFlight;
  }
}

import { sendArtDmx, sendArtSync } from "./artnet.js";

// The ZQ817SA falls back to its built-in standalone program — the red the
// physical button selects — as soon as the Art-Net stream stops arriving. A
// one-shot burst therefore only shows the requested colour for a moment. Real
// consoles never stop transmitting: they resend the current frame continuously
// so the node keeps treating the DMX source as alive. This module does the
// same, holding whatever was last set until something replaces it.
const CONFIGURED_HZ = Number(process.env.ARTNET_REFRESH_HZ);
const REFRESH_HZ = Number.isFinite(CONFIGURED_HZ) && CONFIGURED_HZ > 0 ? CONFIGURED_HZ : 30;
const INTERVAL = Math.min(1000, Math.max(10, Math.round(1000 / REFRESH_HZ)));

export class ArtNetStream {
  #frames = new Map();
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

  /** Which universes are currently being held on air. */
  get holding() {
    return [...this.#frames.values()].map(({ universe, physical, label }) => ({ universe, physical, label }));
  }

  /**
   * Replace the frame held for one universe/port and keep resending it.
   * Resolves once the new frame has gone out at least once, so an HTTP caller
   * only sees success after the controller has actually been addressed.
   */
  async set({ universe, physical = 0, data, label }) {
    this.#frames.set(`${universe}:${physical}`, { universe, physical, data, label });
    this.#start();
    // Wait out any refresh already in flight so this really transmits.
    if (this.#inFlight) await this.#inFlight.catch(() => {});
    await this.#send();
    if (this.lastError) throw this.lastError;
  }

  /** Stop refreshing one universe/port, or everything when no key is given. */
  clear({ universe, physical = 0 } = {}) {
    if (universe === undefined) this.#frames.clear();
    else this.#frames.delete(`${universe}:${physical}`);
    if (this.#frames.size === 0) this.stop();
  }

  stop() {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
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
        for (const { universe, physical, data } of this.#frames.values()) {
          await sendArtDmx({ hosts, universe, physical, data });
        }
        await sendArtSync({ hosts });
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

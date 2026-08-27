import http from "node:http";
import { readFile } from "node:fs/promises";
import { controller, controllerTargets, geometryOf, saveZoneOverrides, setControllerHost, targetMode, updateZone, universesOf, zones } from "./config.js";
import { buildUniverseFrames, channelBlockFrame, solidColorFrames } from "./artnet.js";
import { ArtNetStream } from "./stream.js";
import { loadState, saveState } from "./state.js";

const PORT = Number(process.env.PORT ?? 3000);
const page = await readFile(new URL("../public/index.html", import.meta.url));
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Every frame written here keeps being retransmitted, which is what stops the
// ZQ817SA from reverting to the built-in red its front panel selects.
const stream = new ArtNetStream(controllerTargets);
const state = loadState();

// A running diagnostic must not fight the next command. Each new action takes
// the next token; the timed tests abandon their remaining steps once a newer
// one exists.
let generation = 0;
const nextGeneration = () => (generation += 1);

const BLACK = { r: 0, g: 0, b: 0 };
const WHITE = { r: 255, g: 255, b: 255 };
// Six distinct hues: the controller allows at most six universes per port, so
// one colour per universe is always enough to tell them apart by eye.
const UNIVERSE_COLORS = [
  { name: "red", r: 255, g: 0, b: 0 },
  { name: "green", r: 0, g: 255, b: 0 },
  { name: "blue", r: 0, g: 0, b: 255 },
  { name: "yellow", r: 255, g: 200, b: 0 },
  { name: "cyan", r: 0, g: 255, b: 255 },
  { name: "magenta", r: 255, g: 0, b: 255 },
];

// Deliberately mixed, so no channel can be zero: a section that renders one of
// these as a pure primary is losing a channel, and a section showing a colour
// from an earlier test is not updating at all.
const MIXED_COLORS = [
  { name: "amber", r: 255, g: 140, b: 40 },
  { name: "pink", r: 255, g: 105, b: 180 },
  { name: "violet", r: 150, g: 60, b: 210 },
  { name: "sky blue", r: 100, g: 200, b: 235 },
  { name: "lime", r: 170, g: 255, b: 60 },
  { name: "teal", r: 60, g: 220, b: 190 },
];

function respond(response, status, body, type = "application/json") {
  response.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
  response.end(type === "application/json" ? JSON.stringify(body) : body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 10_000) request.destroy();
    });
    request.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch { reject(new Error("Request body must be valid JSON.")); }
    });
    request.on("error", reject);
  });
}

function number(value, name, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number from ${min} to ${max}.`);
  }
  return Math.round(value);
}

/** The configured targets, or an empty list when the network is not set up yet. */
function safeTargets() {
  try { return controllerTargets(); } catch { return []; }
}

function getZone(zoneId) {
  const zone = zones[zoneId];
  if (!zone) throw new Error("Unknown zone.");
  return zone;
}

/** Everything a caller needs to relate what it asked for to what went on the wire. */
function zoneReport(zoneId) {
  const geometry = geometryOf(getZone(zoneId));
  return {
    zone: zoneId,
    universes: universesOf(getZone(zoneId)),
    pixelCount: geometry.pixelCount,
    refreshHz: stream.refreshHz,
  };
}

/** Put a zone's frames on air across every universe it occupies, and hold them. */
async function paint(zoneId, colorAt, brightness = 100) {
  const zone = getZone(zoneId);
  const geometry = geometryOf(zone);
  const frames = buildUniverseFrames(geometry, colorAt, brightness);
  await stream.replace(zoneId, frames, geometry.physicalPort);
  return geometry;
}

/** Apply and remember a solid colour for the whole zone. */
async function writeZone(zoneId, settings, { remember = true } = {}) {
  const zone = getZone(zoneId);
  const rgb = {
    r: number(settings.r, "r", 0, 255),
    g: number(settings.g, "g", 0, 255),
    b: number(settings.b, "b", 0, 255),
  };
  const brightness = number(settings.brightness, "brightness", 0, 100);
  const geometry = geometryOf(zone);
  await stream.replace(zoneId, solidColorFrames(geometry, rgb, brightness), geometry.physicalPort);
  if (remember) {
    state[zoneId] = { ...rgb, brightness };
    saveState(state);
  }
  return { ...zoneReport(zoneId), rgb, brightness, holding: true };
}

/** Re-apply a zone's remembered colour, defaulting to blackout. */
async function restoreZone(zoneId) {
  const saved = state[zoneId] ?? { r: 0, g: 0, b: 0, brightness: 0 };
  return writeZone(zoneId, saved, { remember: false });
}

/**
 * Universe map — one hue per universe, held on air so the strip can be walked
 * and read. The band order and the position of the first band reveal which
 * physical section each wire universe drives.
 */
async function runUniverseMap(zoneId) {
  nextGeneration();
  const zone = getZone(zoneId);
  const { pixelsPerUniverse } = geometryOf(zone);
  await paint(zoneId, (_run, wireIndex) => UNIVERSE_COLORS[Math.floor(wireIndex / pixelsPerUniverse) % UNIVERSE_COLORS.length]);
  const legend = universesOf(zone).map((universe, index) => ({
    universe,
    color: UNIVERSE_COLORS[index % UNIVERSE_COLORS.length].name,
    pixels: `${index * pixelsPerUniverse + 1}–${Math.min((index + 1) * pixelsPerUniverse, geometryOf(zone).pixelCount)}`,
  }));
  return { ...zoneReport(zoneId), held: true, legend };
}

/**
 * Boundary probe — three red pixels before every universe seam and three green
 * after it, plus a blue marker on the first three pixels. If red and green meet
 * with no gap the controller packs pixels the same way this bridge does.
 */
async function runBoundaryProbe(zoneId) {
  nextGeneration();
  const zone = getZone(zoneId);
  const { pixelsPerUniverse, universeCount } = geometryOf(zone);
  const seams = Array.from({ length: universeCount - 1 }, (_, index) => (index + 1) * pixelsPerUniverse);
  await paint(zoneId, (_run, wireIndex) => {
    if (wireIndex < 3) return { r: 0, g: 0, b: 255 };
    for (const seam of seams) {
      if (wireIndex >= seam - 3 && wireIndex < seam) return { r: 255, g: 0, b: 0 };
      if (wireIndex >= seam && wireIndex < seam + 3) return { r: 0, g: 255, b: 0 };
    }
    return BLACK;
  });
  return { ...zoneReport(zoneId), held: true, seams, marker: "pixels 1–3 blue, red before each seam, green after" };
}

/**
 * Pixel walk — a short white block marching along the run. Where it appears,
 * which way it travels and where it stops give the real pixel count, the
 * position of the data feed, and whether the run is reversed.
 */
async function runPixelWalk(zoneId, options = {}) {
  const token = nextGeneration();
  const zone = getZone(zoneId);
  const { pixelCount } = geometryOf(zone);
  const size = number(options.size ?? 10, "size", 1, pixelCount);
  const stepMs = number(options.stepMs ?? 600, "stepMs", 50, 5000);
  const from = number(options.from ?? 0, "from", 0, pixelCount - 1);
  const to = number(options.to ?? pixelCount, "to", from + 1, pixelCount);
  const step = number(options.step ?? size, "step", 1, pixelCount);
  const positions = [];
  for (let start = from; start < to; start += step) positions.push(start);

  for (const start of positions) {
    if (token !== generation) return { ...zoneReport(zoneId), cancelled: true, steps: positions.length };
    await paint(zoneId, (runIndex) => (runIndex >= start && runIndex < start + size ? WHITE : BLACK));
    await sleep(stepMs);
  }
  if (token === generation) await restoreZone(zoneId);
  return { ...zoneReport(zoneId), steps: positions.length, size, from, to, step, stepMs };
}

/**
 * Channel sweep — raw DMX addresses in blocks, ignoring the pixel model. Which
 * blocks light up shows the addresses the ICs were actually written with, so an
 * address interval that is not the assumed three shows up as gaps.
 */
async function runChannelSweep(zoneId, options = {}) {
  const token = nextGeneration();
  const zone = getZone(zoneId);
  const geometry = geometryOf(zone);
  const block = number(options.block ?? 30, "block", 1, 512);
  const stepMs = number(options.stepMs ?? 900, "stepMs", 50, 5000);
  const universe = number(options.universe ?? geometry.startUniverse, "universe", 0, 0x7fff);
  const blocks = [];
  for (let start = 1; start <= 512 - block + 1; start += block) blocks.push(start);

  for (const start of blocks) {
    if (token !== generation) return { ...zoneReport(zoneId), cancelled: true, universe, steps: blocks.length };
    await stream.replace(zoneId, [{ universe, data: channelBlockFrame(start, block) }], geometry.physicalPort);
    await sleep(stepMs);
  }
  if (token === generation) await restoreZone(zoneId);
  return { ...zoneReport(zoneId), universe, block, stepMs, steps: blocks.length };
}

/**
 * Hue map — one mixed colour per universe, held on air. Every channel is
 * non-zero in each hue, so a section that comes out as a pure primary is losing
 * a channel, while a section showing a colour from an earlier test is not being
 * updated. Pure primaries cannot tell these apart, which is why the universe map
 * left the question open.
 */
async function runHueMap(zoneId) {
  nextGeneration();
  const zone = getZone(zoneId);
  const { pixelsPerUniverse, pixelCount } = geometryOf(zone);
  await paint(zoneId, (_run, wireIndex) => MIXED_COLORS[Math.floor(wireIndex / pixelsPerUniverse) % MIXED_COLORS.length]);
  const legend = universesOf(zone).map((universe, index) => ({
    universe,
    color: MIXED_COLORS[index % MIXED_COLORS.length].name,
    rgb: `${MIXED_COLORS[index % MIXED_COLORS.length].r},${MIXED_COLORS[index % MIXED_COLORS.length].g},${MIXED_COLORS[index % MIXED_COLORS.length].b}`,
    pixels: `${index * pixelsPerUniverse + 1}–${Math.min((index + 1) * pixelsPerUniverse, pixelCount)}`,
  }));
  return { ...zoneReport(zoneId), held: true, legend };
}

/**
 * Stale-section detector — alternates the whole run between two mixed colours.
 * Every section should change together; one that lags, freezes or only sometimes
 * follows is dropping frames rather than rendering them wrongly.
 */
async function runStaleCheck(zoneId, options = {}) {
  const token = nextGeneration();
  const cycles = number(options.cycles ?? 8, "cycles", 1, 60);
  const stepMs = number(options.stepMs ?? 1000, "stepMs", 100, 5000);
  const pair = [MIXED_COLORS[0], MIXED_COLORS[3]];
  const before = stream.stats;
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    if (token !== generation) return { ...zoneReport(zoneId), cancelled: true, cycles };
    const color = pair[cycle % 2];
    await paint(zoneId, () => color);
    await sleep(stepMs);
  }
  const after = stream.stats;
  if (token === generation) await restoreZone(zoneId);
  return {
    ...zoneReport(zoneId),
    cycles,
    stepMs,
    colors: pair.map((color) => color.name),
    // Every universe should have climbed by the same amount over the run.
    framesSent: after.map(({ universe, sent }) => ({
      universe,
      sent: sent - (before.find((entry) => entry.universe === universe)?.sent ?? 0),
    })),
  };
}

/** Change the zone's mapping live, then re-render whatever colour is held. */
async function configureZone(zoneId, patch) {
  nextGeneration();
  const { applied, geometry } = updateZone(zoneId, patch);
  // Retire the old universes before painting the new ones.
  stream.clear({ label: zoneId });
  await restoreZone(zoneId);
  const saved = patch.save ? saveZoneOverrides(zoneId) : null;
  return { ...zoneReport(zoneId), applied, geometry, saved: Boolean(saved) };
}

const ACTIONS = {
  color: (zoneId, body) => writeZone(zoneId, body),
  off: (zoneId) => writeZone(zoneId, { r: 0, g: 0, b: 0, brightness: 0 }),
  "universe-map": (zoneId) => runUniverseMap(zoneId),
  "hue-map": (zoneId) => runHueMap(zoneId),
  "stale-check": (zoneId, body) => runStaleCheck(zoneId, body),
  "boundary-probe": (zoneId) => runBoundaryProbe(zoneId),
  "pixel-walk": (zoneId, body) => runPixelWalk(zoneId, body),
  "channel-sweep": (zoneId, body) => runChannelSweep(zoneId, body),
  config: (zoneId, body) => configureZone(zoneId, body),
};

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/") return respond(response, 200, page, "text/html");
    if (request.method === "GET" && url.pathname === "/api/zones") {
      return respond(response, 200, {
        controller: controller.host,
        zones: Object.fromEntries(Object.entries(zones).map(([id, zone]) => [id, { ...zone, geometry: geometryOf(zone) }])),
        refreshHz: stream.refreshHz,
        holding: stream.holding,
        stats: stream.stats,
        pacing: stream.pacing,
        targets: { mode: targetMode, hosts: safeTargets() },
        lastError: stream.lastError?.message ?? null,
        current: state,
      });
    }
    // A controller that moved to a new address should not need a code edit:
    // the stream resolves its targets every refresh, so this takes effect on
    // the next frame and is written back to controller.local.json.
    if (request.method === "POST" && url.pathname === "/api/controller") {
      const body = await readJson(request);
      const result = setControllerHost(body.host, body.broadcast);
      console.log(`Controller address set to ${result.host} (targets: ${result.targets.join(", ")}).`);
      return respond(response, 200, { ok: true, mode: targetMode, ...result });
    }
    const match = url.pathname.match(/^\/api\/zones\/([a-z0-9_-]+)\/([a-z-]+)$/i);
    if (request.method === "POST" && match) {
      const [, zoneId, action] = match;
      const run = ACTIONS[action];
      if (!run) return respond(response, 404, { ok: false, error: `Unknown action "${action}".` });
      getZone(zoneId);
      const result = await run(zoneId, await readJson(request));
      return respond(response, 200, { ok: true, controller: controller.host, action, ...result });
    }
    return respond(response, 404, { error: "Not found." });
  } catch (error) {
    return respond(response, 400, { ok: false, error: error.message });
  }
});

server.listen(PORT, async () => {
  console.log(`LED controller running at http://localhost:${PORT}`);
  const { refreshHz, universeGapMs } = stream.pacing;
  console.log(`Holding Art-Net output at ${refreshHz} Hz (${universeGapMs} ms between universes) to ${targetMode} ${safeTargets().join(", ") || "nowhere — network not configured"}.`);
  for (const [zoneId, zone] of Object.entries(zones)) {
    const geometry = geometryOf(zone);
    console.log(
      `${zoneId}: ${geometry.pixelCount} pixels × ${geometry.channelsPerPixel} ch on port ${geometry.physicalPort}` +
        ` → universes ${universesOf(zone).join(", ")}`
    );
    if (!state[zoneId]) continue;
    try {
      const restored = await restoreZone(zoneId);
      console.log(`  restored rgb(${restored.rgb.r}, ${restored.rgb.g}, ${restored.rgb.b}) at ${restored.brightness}%.`);
    } catch (error) {
      console.warn(`  could not restore: ${error.message}`);
    }
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stream.stop();
    server.close(() => process.exit(0));
    // The controller resumes its standalone program once the stream stops.
    setTimeout(() => process.exit(0), 500).unref();
  });
}

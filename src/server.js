import http from "node:http";
import { readFile } from "node:fs/promises";
import { controller, controllerTargets, zones } from "./config.js";
import { rgbChannelFrame, solidColorFrame } from "./artnet.js";
import { ArtNetStream } from "./stream.js";
import { loadState, saveState } from "./state.js";

const PORT = Number(process.env.PORT ?? 3000);
const page = await readFile(new URL("../public/index.html", import.meta.url));
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Every frame written here keeps being retransmitted, which is what stops the
// ZQ817SA from reverting to the built-in red its front panel selects.
const stream = new ArtNetStream(controllerTargets);
const state = loadState();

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

function getZone(zoneId) {
  const zone = zones[zoneId];
  if (!zone) throw new Error("Unknown zone.");
  return zone;
}

const wireUniverseOf = (zone) => zone.universe + zone.wireUniverseOffset;

/** Put a zone's colour on air and hold it there until it is changed again. */
async function writeZone(zoneId, settings, { remember = true } = {}) {
  const zone = getZone(zoneId);
  const rgb = {
    r: number(settings.r, "r", 0, 255),
    g: number(settings.g, "g", 0, 255),
    b: number(settings.b, "b", 0, 255),
  };
  const brightness = number(settings.brightness, "brightness", 0, 100);
  const wireUniverse = wireUniverseOf(zone);
  await stream.set({
    universe: wireUniverse,
    physical: zone.physicalPort,
    data: solidColorFrame(zone, rgb, brightness),
    label: zoneId,
  });
  if (remember) {
    state[zoneId] = { ...rgb, brightness };
    saveState(state);
  }
  return { zone: zoneId, displayUniverse: zone.universe, wireUniverse, rgb, brightness, holding: true, refreshHz: stream.refreshHz };
}

async function runRgbDiagnostic(zoneId, createFrame, wireUniverse) {
  const zone = getZone(zoneId);
  for (const rgb of [{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }, { r: 0, g: 0, b: 255 }]) {
    await stream.set({ universe: wireUniverse, physical: zone.physicalPort, data: createFrame(zone, rgb), label: `${zoneId}:test` });
    await sleep(1500);
  }
  // A test must not leave a stray universe streaming next to the live one.
  stream.clear({ universe: wireUniverse, physical: zone.physicalPort });
  await restoreZone(zoneId);
  return { zone: zoneId, displayUniverse: zone.universe, wireUniverse };
}

async function runChannelTest(zoneId, zeroBased) {
  const zone = getZone(zoneId);
  const wireUniverse = zone.universe + (zeroBased ? -1 : zone.wireUniverseOffset);
  return runRgbDiagnostic(zoneId, (profile, rgb) => rgbChannelFrame(profile, rgb, 100), wireUniverse);
}

async function runPixelTest(zoneId) {
  return runRgbDiagnostic(zoneId, (profile, rgb) => solidColorFrame(profile, rgb, 100), wireUniverseOf(getZone(zoneId)));
}

/** Re-apply a zone's remembered colour, defaulting to blackout. */
async function restoreZone(zoneId) {
  const saved = state[zoneId] ?? { r: 0, g: 0, b: 0, brightness: 0 };
  return writeZone(zoneId, saved, { remember: false });
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/") return respond(response, 200, page, "text/html");
    if (request.method === "GET" && url.pathname === "/api/zones") {
      return respond(response, 200, {
        controller: controller.host,
        zones,
        refreshHz: stream.refreshHz,
        holding: stream.holding,
        current: state,
      });
    }
    const match = url.pathname.match(/^\/api\/zones\/([a-z0-9_-]+)\/(color|off|pixel-test|channel-test|zero-based-channel-test)$/i);
    if (request.method === "POST" && match) {
      const [, zoneId, action] = match;
      const result = action === "off"
        ? await writeZone(zoneId, { r: 0, g: 0, b: 0, brightness: 0 })
        : action === "pixel-test"
          ? await runPixelTest(zoneId)
          : action === "channel-test"
            ? await runChannelTest(zoneId, false)
            : action === "zero-based-channel-test"
              ? await runChannelTest(zoneId, true)
          : await writeZone(zoneId, await readJson(request));
      return respond(response, 200, { ok: true, controller: controller.host, ...result });
    }
    return respond(response, 404, { error: "Not found." });
  } catch (error) {
    return respond(response, 400, { ok: false, error: error.message });
  }
});

server.listen(PORT, async () => {
  console.log(`LED controller running at http://localhost:${PORT}`);
  console.log(`Holding Art-Net output at ${stream.refreshHz} Hz so the controller never falls back to its built-in program.`);
  for (const zoneId of Object.keys(state)) {
    if (!zones[zoneId]) continue;
    try {
      const restored = await restoreZone(zoneId);
      console.log(`Restored ${zoneId}: rgb(${restored.rgb.r}, ${restored.rgb.g}, ${restored.rgb.b}) at ${restored.brightness}%.`);
    } catch (error) {
      console.warn(`Could not restore ${zoneId}: ${error.message}`);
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

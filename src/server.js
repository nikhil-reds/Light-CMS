import http from "node:http";
import { readFile } from "node:fs/promises";
import { controller, zones } from "./config.js";
import { rgbChannelFrame, sendRepeatedArtDmx, solidColorFrame } from "./artnet.js";

const PORT = Number(process.env.PORT ?? 3000);
const page = await readFile(new URL("../public/index.html", import.meta.url));
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function controllerTargets() {
  if (!controller.host || !controller.broadcast) {
    throw new Error("Controller network is not configured. Set CONTROLLER_HOST and ARTNET_BROADCAST to the ZQ817SA's actual LAN addresses.");
  }
  return [controller.host, controller.broadcast];
}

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

async function writeZone(zoneId, settings) {
  const zone = zones[zoneId];
  if (!zone) throw new Error("Unknown zone.");
  const rgb = {
    r: number(settings.r, "r", 0, 255),
    g: number(settings.g, "g", 0, 255),
    b: number(settings.b, "b", 0, 255),
  };
  const brightness = number(settings.brightness, "brightness", 0, 100);
  const wireUniverse = zone.universe + zone.wireUniverseOffset;
  const data = solidColorFrame(zone, rgb, brightness);
  await sendRepeatedArtDmx({ hosts: controllerTargets(), universe: wireUniverse, physical: zone.physicalPort, data });
  return { zone: zoneId, displayUniverse: zone.universe, wireUniverse, rgb, brightness };
}

function getZone(zoneId) {
  const zone = zones[zoneId];
  if (!zone) throw new Error("Unknown zone.");
  return zone;
}

async function runRgbDiagnostic(zoneId, createFrame, wireUniverse) {
  const zone = getZone(zoneId);
  const targets = controllerTargets();
  for (const rgb of [{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }, { r: 0, g: 0, b: 255 }]) {
    await sendRepeatedArtDmx({ hosts: targets, universe: wireUniverse, physical: zone.physicalPort, data: createFrame(zone, rgb), repeats: 25, interval: 40 });
    await sleep(1000);
  }
  await sendRepeatedArtDmx({ hosts: targets, universe: wireUniverse, physical: zone.physicalPort, data: createFrame(zone, { r: 0, g: 0, b: 0 }), repeats: 5, interval: 40 });
  return { zone: zoneId, displayUniverse: zone.universe, wireUniverse };
}

async function runChannelTest(zoneId, zeroBased) {
  const zone = getZone(zoneId);
  const wireUniverse = zone.universe + (zeroBased ? -1 : zone.wireUniverseOffset);
  return runRgbDiagnostic(zoneId, (profile, rgb) => rgbChannelFrame(profile, rgb, 100), wireUniverse);
}

async function runPixelTest(zoneId) {
  const zone = getZone(zoneId);
  return runRgbDiagnostic(zoneId, (profile, rgb) => solidColorFrame(profile, rgb, 100), zone.universe + zone.wireUniverseOffset);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/") return respond(response, 200, page, "text/html");
    if (request.method === "GET" && url.pathname === "/api/zones") {
      return respond(response, 200, { controller: controller.host, zones });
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

server.listen(PORT, () => console.log(`LED controller running at http://localhost:${PORT}`));

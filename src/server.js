import http from "node:http";
import { readFile } from "node:fs/promises";
import { controller, zones } from "./config.js";
import { sendRepeatedArtDmx, solidColorFrame } from "./artnet.js";

const PORT = Number(process.env.PORT ?? 3000);
const page = await readFile(new URL("../public/index.html", import.meta.url));
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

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
  const data = solidColorFrame(zone, rgb, brightness);
  await sendRepeatedArtDmx({ hosts: [controller.host, controller.broadcast], universe: zone.universe, data });
  return { zone: zoneId, universe: zone.universe, rgb, brightness };
}

async function runColorTest(zoneId) {
  for (const rgb of [{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }, { r: 0, g: 0, b: 255 }]) {
    await writeZone(zoneId, { ...rgb, brightness: 100 });
    await sleep(1000);
  }
  await writeZone(zoneId, { r: 0, g: 0, b: 0, brightness: 0 });
}

async function runUniverseScan() {
  const testZone = { pixelCount: 170, colorOrder: "RGB" };
  const targets = [controller.host, controller.broadcast];
  for (const rgb of [{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }, { r: 0, g: 0, b: 255 }]) {
    const data = solidColorFrame(testZone, rgb, 100);
    await Promise.all([...Array(32).keys()].map((universe) => sendRepeatedArtDmx({ hosts: targets, universe, data, repeats: 3, interval: 30 })));
    await sleep(1200);
  }
  const off = solidColorFrame(testZone, { r: 0, g: 0, b: 0 }, 0);
  await Promise.all([...Array(32).keys()].map((universe) => sendRepeatedArtDmx({ hosts: targets, universe, data: off, repeats: 3, interval: 30 })));
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/") return respond(response, 200, page, "text/html");
    if (request.method === "GET" && url.pathname === "/api/zones") {
      return respond(response, 200, { controller: controller.host, zones });
    }
    if (request.method === "POST" && url.pathname === "/api/scan-universes") {
      await runUniverseScan();
      return respond(response, 200, { ok: true, controller: controller.host, universes: "0-31" });
    }
    const match = url.pathname.match(/^\/api\/zones\/([a-z0-9_-]+)\/(color|off|test)$/i);
    if (request.method === "POST" && match) {
      const [, zoneId, action] = match;
      const result = action === "off"
        ? await writeZone(zoneId, { r: 0, g: 0, b: 0, brightness: 0 })
        : action === "test"
          ? (await runColorTest(zoneId), { zone: zoneId, universe: zones[zoneId]?.universe })
          : await writeZone(zoneId, await readJson(request));
      return respond(response, 200, { ok: true, controller: controller.host, ...result });
    }
    return respond(response, 404, { error: "Not found." });
  } catch (error) {
    return respond(response, 400, { ok: false, error: error.message });
  }
});

server.listen(PORT, () => console.log(`LED controller running at http://localhost:${PORT}`));

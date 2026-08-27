import os from "node:os";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Local, machine-specific settings. Kept out of git because the controller's
// address depends on which LAN it is plugged into, and the strip's mapping
// depends on how this particular install is wired.
const LOCAL_FILE = fileURLToPath(new URL("../controller.local.json", import.meta.url));

function readLocalFile() {
  try {
    const parsed = JSON.parse(readFileSync(LOCAL_FILE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalFile(file) {
  const temporary = `${LOCAL_FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`);
  renameSync(temporary, LOCAL_FILE);
}

/** Directed broadcast address for whichever local interface can reach `host`. */
function broadcastFor(host) {
  if (!host) return "";
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      const ip = address.address.split(".").map(Number);
      const mask = address.netmask.split(".").map(Number);
      const target = host.split(".").map(Number);
      if (target.length !== 4 || target.some(Number.isNaN)) return "";
      const sameSubnet = ip.every((octet, index) => (octet & mask[index]) === (target[index] & mask[index]));
      if (sameSubnet) return ip.map((octet, index) => (octet & mask[index]) | (~mask[index] & 255)).join(".");
    }
  }
  return "";
}

/** First non-blank value, so an empty env var behaves like an unset one. */
function pick(...values) {
  return values.find((value) => typeof value === "string" && value.trim() !== "")?.trim() ?? "";
}

const local = readLocalFile();
const host = pick(process.env.CONTROLLER_HOST, local.host);

// Confirmed ZQ817SA network profile. The controller itself must remain set to
// UCS5603 + Output By 485, with an Art-Net start universe and universes-per-port
// that match the zone geometry below.
export const controller = {
  // Must be the controller's full IPv4 address, not just its final octet. Verify
  // it with `npm run discover`, which only reports hosts that answer ArtPoll.
  host,
  // Some low-cost controllers accept only directed Art-Net broadcast. Sending to
  // both targets makes the bridge work with either unicast-only or broadcast-only
  // firmware. Derived from the matching local interface when not set explicitly.
  broadcast: pick(process.env.ARTNET_BROADCAST, local.broadcast, broadcastFor(host)),
  port: 6454,
};

// Sending every frame twice — once unicast, once to the directed broadcast —
// doubles the packet rate the controller has to absorb, and a four-universe zone
// at 30 Hz is already 240 packets a second. Unicast alone is enough once the
// address is known; ARTNET_TARGETS=both restores the belt-and-braces behaviour
// for firmware that only listens to broadcast.
const TARGET_MODE = pick(process.env.ARTNET_TARGETS, local.targets, "unicast").toLowerCase();

const MISSING_NETWORK =
  "Controller network is not configured. Run `npm run discover` to find the ZQ817SA, " +
  "then set host/broadcast in controller.local.json or pass CONTROLLER_HOST and ARTNET_BROADCAST.";

/** Where each Art-Net packet goes, or a message explaining what is missing. */
export function controllerTargets() {
  const targets = [];
  if (TARGET_MODE !== "broadcast" && controller.host) targets.push(controller.host);
  if (TARGET_MODE !== "unicast" && controller.broadcast) targets.push(controller.broadcast);
  if (targets.length === 0) throw new Error(MISSING_NETWORK);
  return targets;
}

export const targetMode = TARGET_MODE;

/**
 * Point the bridge at a different controller and remember it. The stream asks
 * for its targets on every refresh, so the change takes effect on the next
 * frame without a restart.
 */
export function setControllerHost(host, broadcast) {
  const value = String(host ?? "").trim();
  const octets = value.split(".");
  if (octets.length !== 4 || octets.some((octet) => !/^\d{1,3}$/.test(octet) || Number(octet) > 255)) {
    throw new Error(`"${value}" is not a valid IPv4 address.`);
  }
  const explicitBroadcast = String(broadcast ?? "").trim();
  const derived = broadcastFor(value);
  controller.host = value;
  controller.broadcast = explicitBroadcast || derived;

  const file = readLocalFile();
  file.host = value;
  if (explicitBroadcast) file.broadcast = explicitBroadcast;
  else delete file.broadcast;
  writeLocalFile(file);

  return {
    host: controller.host,
    broadcast: controller.broadcast,
    targets: controllerTargets(),
    // No matching local interface means nothing on this machine can route to
    // it — worth saying out loud rather than silently streaming into a void.
    reachable: Boolean(derived),
  };
}

// One Art-Net universe carries 512 DMX channels, and the ZQ817SA accepts up to
// six universes per output port (manual section 4.10.3), so a single port tops
// out at 1020 RGB pixels.
export const CHANNELS_PER_UNIVERSE = 512;
export const MAX_UNIVERSES_PER_PORT = 6;

/**
 * Fixture description per output port. A 10 m run at 60 LED/m is 600 pixels =
 * 1800 channels, which needs four universes; sending only one is why most of
 * the strip stayed dark. Every value here can be overridden per machine from
 * controller.local.json ({"zones": {"entrance": {...}}}) so the mapping can be
 * corrected against the hardware without editing code.
 */
const defaultZones = {
  entrance: {
    name: "PORT1 · UCS5603 / 485",
    port: 1,
    physicalPort: 1,
    icType: "UCS5603",
    outputMode: "485",
    // DMX start address, used by the raw channel probes only.
    startAddress: 1,
    // Wire universe of this port's FIRST universe. Art-Net addresses universes
    // from zero while the controller's panel counts from one, so a panel start
    // universe of 1 is wire universe 0. Sending 1-4 instead of 0-3 left the
    // first 170 pixels dark and pushed the last universe off the end of the
    // port. `npm run discover` prints what PORT1 actually listens on.
    startUniverse: 0,
    // 10 m x 60 LED/m. Confirm with the pixel-walk diagnostic.
    pixelCount: 600,
    // 3 for RGB, 4 for RGBW (`Light Color Deptch` on the controller).
    channelsPerPixel: 3,
    // 170 RGB pixels fill 510 of 512 channels, so no pixel straddles a universe
    // boundary. The boundary probe confirms the controller agrees.
    pixelsPerUniverse: 170,
    // One order for the whole run, or an array with one entry per universe when
    // the run joins reels that are wired differently.
    colorOrder: "RGB",
    // Lifts mid-range channels to compensate for a controller that crushes them:
    // out = 255 * (in/255) ** (1/gamma). 1 leaves the values untouched, which is
    // what every measurement so far was taken with.
    gamma: 1,
    // Set when the data line enters the far end of the run and the walk test
    // therefore travels backwards.
    reverse: false,
  },
};

function mergeOverrides(base, overrides) {
  if (!overrides || typeof overrides !== "object") return { ...base };
  const merged = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    if (key in base && value !== undefined && value !== null) merged[key] = value;
  }
  return merged;
}

export const zones = Object.fromEntries(
  Object.entries(defaultZones).map(([id, zone]) => [id, mergeOverrides(zone, local.zones?.[id])])
);

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));

/**
 * Everything the frame builder needs, with the derived values in one place:
 * how many pixels fit in a universe, and therefore how many universes this zone
 * occupies and which wire universes those are.
 */
export function geometryOf(zone) {
  const channelsPerPixel = clampInt(zone.channelsPerPixel ?? 3, 1, 4);
  const maxPerUniverse = Math.floor(CHANNELS_PER_UNIVERSE / channelsPerPixel);
  const pixelsPerUniverse = clampInt(zone.pixelsPerUniverse ?? maxPerUniverse, 1, maxPerUniverse);
  const pixelCount = clampInt(zone.pixelCount ?? pixelsPerUniverse, 1, pixelsPerUniverse * MAX_UNIVERSES_PER_PORT);
  // Pad or trim each colour order so it always describes exactly one pixel.
  const normalizeOrder = (order) =>
    (String(order ?? "RGB").toUpperCase() + "W").slice(0, channelsPerPixel).padEnd(channelsPerPixel, "W");
  const orders = (Array.isArray(zone.colorOrder) ? zone.colorOrder : [zone.colorOrder]).map(normalizeOrder);
  const universeCount = Math.ceil(pixelCount / pixelsPerUniverse);
  const gammaValue = Number(zone.gamma);
  return {
    channelsPerPixel,
    pixelsPerUniverse,
    pixelCount,
    colorOrder: orders[0],
    // One entry per universe; sections that are not overridden reuse the first.
    colorOrders: Array.from({ length: universeCount }, (_, index) => orders[index] ?? orders[0]),
    gamma: Number.isFinite(gammaValue) && gammaValue > 0 ? gammaValue : 1,
    startUniverse: clampInt(zone.startUniverse ?? 0, 0, 0x7fff),
    physicalPort: clampInt(zone.physicalPort ?? 0, 0, 255),
    reverse: Boolean(zone.reverse),
    universeCount,
  };
}

/** The wire universes a zone occupies, first to last. */
export function universesOf(zone) {
  const { startUniverse, universeCount } = geometryOf(zone);
  return Array.from({ length: universeCount }, (_, index) => startUniverse + index);
}

const NUMERIC_FIELDS = {
  startUniverse: [0, 0x7fff],
  pixelCount: [1, MAX_UNIVERSES_PER_PORT * CHANNELS_PER_UNIVERSE],
  channelsPerPixel: [1, 4],
  pixelsPerUniverse: [1, CHANNELS_PER_UNIVERSE],
  gamma: [0.1, 4],
};

/**
 * Apply a mapping change to a live zone. Validation is strict because a wrong
 * value here silently addresses the wrong part of the strip.
 */
export function updateZone(zoneId, patch) {
  const zone = zones[zoneId];
  if (!zone) throw new Error("Unknown zone.");
  const applied = {};
  for (const [field, [min, max]] of Object.entries(NUMERIC_FIELDS)) {
    if (patch[field] === undefined) continue;
    const value = Number(patch[field]);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${field} must be a number from ${min} to ${max}.`);
    }
    // Gamma is the one fractional setting; everything else is whole units.
    applied[field] = field === "gamma" ? Math.round(value * 100) / 100 : Math.round(value);
  }
  if (patch.colorOrder !== undefined) {
    const orders = (Array.isArray(patch.colorOrder) ? patch.colorOrder : [patch.colorOrder]).map((entry) =>
      String(entry).toUpperCase()
    );
    if (!orders.every((order) => /^[RGBW]{1,4}$/.test(order))) {
      throw new Error("colorOrder must use the letters R, G, B and W.");
    }
    applied.colorOrder = Array.isArray(patch.colorOrder) ? orders : orders[0];
  }
  if (patch.reverse !== undefined) applied.reverse = Boolean(patch.reverse);

  const geometry = geometryOf({ ...zone, ...applied });
  if (geometry.universeCount > MAX_UNIVERSES_PER_PORT) {
    throw new Error(
      `That needs ${geometry.universeCount} universes; the controller allows ${MAX_UNIVERSES_PER_PORT} per port.`
    );
  }
  Object.assign(zone, applied);
  return { zone, applied, geometry };
}

/** Persist a zone's mapping to controller.local.json, keeping the rest of the file. */
export function saveZoneOverrides(zoneId) {
  const zone = zones[zoneId];
  if (!zone) throw new Error("Unknown zone.");
  const file = readLocalFile();
  const { startUniverse, pixelCount, channelsPerPixel, pixelsPerUniverse, colorOrder, gamma, reverse } = zone;
  file.zones = {
    ...file.zones,
    [zoneId]: { startUniverse, pixelCount, channelsPerPixel, pixelsPerUniverse, colorOrder, gamma, reverse },
  };
  const temporary = `${LOCAL_FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`);
  renameSync(temporary, LOCAL_FILE);
  return file.zones[zoneId];
}

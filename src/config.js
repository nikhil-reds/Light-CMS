import os from "node:os";
import { readFileSync } from "node:fs";

// Local, machine-specific network settings. Kept out of git because the
// controller's address depends on which LAN it is plugged into.
const LOCAL_FILE = new URL("../controller.local.json", import.meta.url);

function readLocalFile() {
  try {
    return JSON.parse(readFileSync(LOCAL_FILE, "utf8"));
  } catch {
    return {};
  }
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
// UCS5603 + Output By 485 + Art-Net start universe 1 + 1 universe per port.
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

/** Unicast + broadcast targets, or a message explaining what is missing. */
export function controllerTargets() {
  if (!controller.host || !controller.broadcast) {
    throw new Error(
      "Controller network is not configured. Run `npm run discover` to find the ZQ817SA, " +
        "then set host/broadcast in controller.local.json or pass CONTROLLER_HOST and ARTNET_BROADCAST."
    );
  }
  return [controller.host, controller.broadcast];
}

// Universe values are zero-based Art-Net universe addresses.
// A single RGB universe can hold at most 170 pixels (510 DMX channels).
export const zones = {
  entrance: {
    name: "PORT1 · UCS5603 / 485",
    port: 1,
    physicalPort: 1,
    icType: "UCS5603",
    outputMode: "485",
    startAddress: 1,
    // The universe shown in the ZQ817SA menu.
    universe: 1,
    // Art-Net encodes addresses from zero. Leave at 0 first; use the UI's
    // zero-based diagnostic if the controller labels its first universe "1".
    wireUniverseOffset: 0,
    universeCount: 1,
    // One RGB universe has room for 170 pixels. Replace this if PORT1 uses
    // fewer pixels; it is intentionally filled for the initial diagnosis.
    pixelCount: 170,
    colorOrder: "RGB",
  },
};

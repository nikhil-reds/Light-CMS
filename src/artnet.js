import dgram from "node:dgram";

const ART_NET_PORT = 6454;

// Art-Net sequence numbers run 1-255 per universe and wrap; zero is the special
// value that disables sequence handling, so a node can neither order frames nor
// notice one went missing. Tracked per universe because each is its own stream.
const sequences = new Map();

function nextSequence(universe) {
  const next = (sequences.get(universe) ?? 0) % 255 + 1;
  sequences.set(universe, next);
  return next;
}

// One long-lived socket. Re-creating a socket per packet is fine for a few
// one-shot bursts, but the output stream sends tens of packets per second.
let socketPromise;
let activeSocket;

function getSocket() {
  socketPromise ??= new Promise((resolve, reject) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const onBindError = (error) => {
      socketPromise = undefined;
      reject(error);
    };
    socket.once("error", onBindError);
    socket.bind(0, () => {
      socket.off("error", onBindError);
      socket.setBroadcast(true);
      // Never hold the process open just because the sender exists; the HTTP
      // server and the output timer decide the lifetime instead.
      socket.unref();
      socket.on("error", () => {
        // Drop the cached socket so the next send rebuilds it. Per-send errors
        // are still reported through the send callback.
        if (activeSocket === socket) {
          socketPromise = undefined;
          activeSocket = undefined;
        }
        try { socket.close(); } catch { /* already closed */ }
      });
      activeSocket = socket;
      resolve(socket);
    });
  });
  return socketPromise;
}

/** Release the shared socket, e.g. before a short-lived script exits. */
export async function closeArtNet() {
  const pending = socketPromise;
  socketPromise = undefined;
  activeSocket = undefined;
  if (!pending) return;
  try {
    const socket = await pending;
    socket.close();
  } catch { /* nothing to close */ }
}

async function sendPacket(hosts, packet) {
  const socket = await getSocket();
  await Promise.all(
    hosts.map(
      (host) =>
        new Promise((resolve, reject) => {
          socket.send(packet, ART_NET_PORT, host, (error) => (error ? reject(error) : resolve()));
        })
    )
  );
}

/** Construct and send an ArtDMX packet for one Art-Net universe. */
export function sendArtDmx({ hosts, universe, data, physical = 0 }) {
  if (!Number.isInteger(universe) || universe < 0 || universe > 0x7fff) {
    throw new Error("Universe must be an integer from 0 to 32767.");
  }
  if (!Buffer.isBuffer(data) || data.length < 2 || data.length > 512) {
    throw new Error("DMX data must contain 2 to 512 bytes.");
  }
  if (!Number.isInteger(physical) || physical < 0 || physical > 255) {
    throw new Error("Physical port must be an integer from 0 to 255.");
  }

  const packet = Buffer.alloc(18 + data.length);
  packet.write("Art-Net\0", 0, "ascii");
  packet.writeUInt16LE(0x5000, 8); // OpDmx
  packet.writeUInt16BE(14, 10); // Art-Net protocol version
  packet[12] = nextSequence(universe);
  packet[13] = physical;
  packet.writeUInt16LE(universe, 14);
  packet.writeUInt16BE(data.length, 16);
  data.copy(packet, 18);

  return sendPacket(hosts, packet);
}

/** Flush ArtDMX data on receivers that use Art-Net's optional sync mechanism. */
export function sendArtSync({ hosts }) {
  const packet = Buffer.alloc(14);
  packet.write("Art-Net\0", 0, "ascii");
  packet.writeUInt16LE(0x5200, 8); // OpSync
  packet.writeUInt16BE(14, 10);
  return sendPacket(hosts, packet);
}

/**
 * Repeat a frame for receivers that require a short Art-Net stream before they
 * update their output. Each repeat is sent to every supplied target.
 */
export async function sendRepeatedArtDmx({ hosts, universe, data, physical = 0, repeats = 5, interval = 40 }) {
  for (let index = 0; index < repeats; index += 1) {
    await sendArtDmx({ hosts, universe, data, physical });
    await sendArtSync({ hosts });
    if (index < repeats - 1) await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
const BLACK = { r: 0, g: 0, b: 0, w: 0 };
const clampByte = (value) => Math.min(255, Math.max(0, Math.round(value || 0)));

/**
 * Paint a zone across every universe it occupies.
 *
 * `colorAt(pixelIndex, wireIndex)` is asked for each pixel in run order — index
 * 0 is the first pixel of the physical run — and returns `{r,g,b,w}`. Diagnostics
 * that care about the wire layout rather than the run use the second argument,
 * which ignores `reverse`. One DMX universe
 * holds `pixelsPerUniverse` pixels, so a 600-pixel run produces four frames.
 * Sending only the first frame is what left most of the strip dark.
 *
 * @returns {{universe: number, data: Buffer}[]} one full 512-byte frame per universe
 */
export function buildUniverseFrames(geometry, colorAt, brightness = 100) {
  const { pixelCount, channelsPerPixel, pixelsPerUniverse, colorOrders, startUniverse, universeCount, reverse, gamma } = geometry;
  const scale = brightness / 100;
  // A 256-entry table costs nothing to build and keeps the per-pixel loop to a
  // lookup even for a 600-pixel run.
  const curve = Array.from({ length: 256 }, (_, value) =>
    clampByte(gamma === 1 ? value * scale : 255 * (((value * scale) / 255) ** (1 / gamma)))
  );
  const frames = [];
  for (let index = 0; index < universeCount; index += 1) {
    // Always send the complete DMX universe. Although Art-Net permits a shorter
    // payload, the ZQ817SA and other low-cost pixel controllers can ignore it.
    const data = Buffer.alloc(512);
    // Sections joined from differently wired reels can each carry their own order.
    const colorOrder = colorOrders?.[index] ?? geometry.colorOrder;
    const first = index * pixelsPerUniverse;
    const count = Math.min(pixelsPerUniverse, pixelCount - first);
    for (let slot = 0; slot < count; slot += 1) {
      const wireIndex = first + slot;
      // The wire is addressed from the controller's first pixel; `reverse` maps
      // that back to the run's own numbering when the data enters the far end.
      const color = colorAt(reverse ? pixelCount - 1 - wireIndex : wireIndex, wireIndex) ?? BLACK;
      const offset = slot * channelsPerPixel;
      for (let channel = 0; channel < channelsPerPixel; channel += 1) {
        const component = colorOrder[channel].toLowerCase();
        data[offset + channel] = curve[clampByte(color[component])];
      }
    }
    frames.push({ universe: startUniverse + index, data });
  }
  return frames;
}

/** Every universe of the zone painted one colour. */
export function solidColorFrames(geometry, rgb, brightness) {
  const color = { w: 0, ...rgb };
  return buildUniverseFrames(geometry, () => color, brightness);
}

/**
 * Raw DMX channels, bypassing the pixel model entirely: light `length` channels
 * from `startChannel` (1-based DMX address) so the responding addresses can be
 * found even when the pixel geometry is still unknown.
 */
export function channelBlockFrame(startChannel, length, value = 255) {
  const start = Math.round(startChannel) - 1;
  if (!Number.isInteger(start) || start < 0 || start >= 512) {
    throw new Error("startChannel must be a DMX address from 1 to 512.");
  }
  const frame = Buffer.alloc(512);
  frame.fill(clampByte(value), start, Math.min(512, start + Math.max(1, Math.round(length))));
  return frame;
}

/** A channel-level probe: DMX start address 1 is byte zero in the ArtDMX data. */
export function rgbChannelFrame({ startAddress = 1 }, rgb, brightness) {
  const start = startAddress - 1;
  if (!Number.isInteger(startAddress) || start < 0 || start + 2 >= 512) {
    throw new Error("startAddress must leave room for three RGB channels in one DMX universe.");
  }
  const scale = brightness / 100;
  const frame = Buffer.alloc(512);
  frame[start] = Math.round(rgb.r * scale);
  frame[start + 1] = Math.round(rgb.g * scale);
  frame[start + 2] = Math.round(rgb.b * scale);
  return frame;
}

import dgram from "node:dgram";

const ART_NET_PORT = 6454;

/** Construct and send an ArtDMX packet for one Art-Net universe. */
export function sendArtDmx({ hosts, universe, data }) {
  if (!Number.isInteger(universe) || universe < 0 || universe > 0x7fff) {
    throw new Error("Universe must be an integer from 0 to 32767.");
  }
  if (!Buffer.isBuffer(data) || data.length < 2 || data.length > 512) {
    throw new Error("DMX data must contain 2 to 512 bytes.");
  }

  const packet = Buffer.alloc(18 + data.length);
  packet.write("Art-Net\0", 0, "ascii");
  packet.writeUInt16LE(0x5000, 8); // OpDmx
  packet.writeUInt16BE(14, 10); // Art-Net protocol version
  packet[12] = 0; // sequence: zero disables sequence handling
  packet[13] = 0; // physical port
  packet.writeUInt16LE(universe, 14);
  packet.writeUInt16BE(data.length, 16);
  data.copy(packet, 18);

  const socket = dgram.createSocket("udp4");
  return new Promise((resolve, reject) => {
    socket.bind(0, () => {
      socket.setBroadcast(true);
      let outstanding = hosts.length;
      let failure;
      for (const host of hosts) {
        socket.send(packet, ART_NET_PORT, host, (error) => {
          if (error) failure ??= error;
          outstanding -= 1;
          if (outstanding === 0) {
            socket.close();
            if (failure) reject(failure);
            else resolve();
          }
        });
      }
    });
    socket.once("error", (error) => {
      socket.close();
      reject(error);
    });
  });
}

/**
 * Repeat a frame for receivers that require a short Art-Net stream before they
 * update their output. Each repeat is sent to every supplied target.
 */
export async function sendRepeatedArtDmx({ hosts, universe, data, repeats = 5, interval = 40 }) {
  for (let index = 0; index < repeats; index += 1) {
    await sendArtDmx({ hosts, universe, data });
    if (index < repeats - 1) await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export function solidColorFrame({ pixelCount, colorOrder }, rgb, brightness) {
  const scale = brightness / 100;
  const channels = {
    R: Math.round(rgb.r * scale),
    G: Math.round(rgb.g * scale),
    B: Math.round(rgb.b * scale),
    W: 0,
  };
  const valuesPerPixel = [...colorOrder].map((channel) => channels[channel]);
  // Always send the complete DMX universe. Although Art-Net permits a shorter
  // payload, the ZQ817SA and other low-cost pixel controllers can ignore it.
  const frame = Buffer.alloc(512);
  for (let offset = 0; offset < frame.length; offset += valuesPerPixel.length) {
    if (offset + valuesPerPixel.length > frame.length || offset / valuesPerPixel.length >= pixelCount) break;
    frame.set(valuesPerPixel, offset);
  }
  return frame;
}

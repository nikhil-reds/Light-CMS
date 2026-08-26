import dgram from "node:dgram";
import os from "node:os";
import { pathToFileURL } from "node:url";

/** Every IPv4 broadcast address this machine can reach, so no subnet is hard-coded. */
function localBroadcasts() {
  const targets = new Set();
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      const ip = address.address.split(".").map(Number);
      const mask = address.netmask.split(".").map(Number);
      targets.add(ip.map((octet, index) => (octet & mask[index]) | (~mask[index] & 255)).join("."));
    }
  }
  return [...targets];
}

function readNullTerminated(buffer, start, end) {
  const zero = buffer.indexOf(0, start);
  return buffer.subarray(start, zero === -1 || zero > end ? end : zero).toString("ascii").trim();
}

/**
 * ArtPollReply describes four output ports at a time. An eight-port node such as
 * the ZQ817SA therefore answers twice, distinguishing the pages by BindIndex —
 * so replies must be keyed by ip+bindIndex or the first four ports are lost.
 */
export function parseArtPollReply(message) {
  if (message.length < 212 || message.toString("ascii", 0, 8) !== "Art-Net\0" || message.readUInt16LE(8) !== 0x2100) return null;
  const net = message[18];
  const sub = message[19];
  const bindIndex = message[211] || 1;
  const portCount = Math.min(4, message.readUInt16BE(172));
  const ports = [];
  for (let index = 0; index < portCount; index += 1) {
    ports.push({
      // Ports are numbered across pages: BindIndex 2 carries PORT5–PORT8.
      port: (bindIndex - 1) * 4 + index + 1,
      // The 15-bit Art-Net port address the controller listens on for this output.
      universe: (net << 8) | (sub << 4) | (message[190 + index] & 0x0f),
      output: Boolean(message[174 + index] & 0x80),
      receivingData: Boolean(message[182 + index] & 0x80),
    });
  }
  return {
    ip: [...message.subarray(10, 14)].join("."),
    bindIndex,
    shortName: readNullTerminated(message, 26, 44),
    longName: readNullTerminated(message, 44, 108),
    net,
    sub,
    ports,
  };
}

function main() {
  const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
  const replies = new Map();
  socket.on("message", (message) => {
    const reply = parseArtPollReply(message);
    if (reply) replies.set(`${reply.ip}#${reply.bindIndex}`, reply);
  });
  socket.on("error", (error) => { console.error(error.message); process.exitCode = 1; });

  socket.bind(6454, () => {
    socket.setBroadcast(true);
    const poll = Buffer.alloc(14);
    poll.write("Art-Net\0", 0, "ascii");
    poll.writeUInt16LE(0x2000, 8); // OpPoll
    poll.writeUInt16BE(14, 10);
    poll[12] = 0; // TalkToMe
    poll[13] = 0x10; // Priority
    const targets = localBroadcasts();
    console.log(`Polling for Art-Net nodes on ${targets.join(", ") || "no IPv4 networks"}…`);
    for (const target of targets) socket.send(poll, 6454, target);
  });

  setTimeout(() => {
    socket.close();
    if (replies.size === 0) {
      console.log("No Art-Net replies received.");
      process.exitCode = 2;
      return;
    }

    const pages = [...replies.values()];
    const nodes = new Map();
    for (const page of pages) {
      const node = nodes.get(page.ip) ?? { ip: page.ip, shortName: page.shortName, longName: page.longName, ports: [] };
      node.ports.push(...page.ports);
      nodes.set(page.ip, node);
    }

    console.table([...nodes.values()].map(({ ip, shortName, longName, ports }) => ({ ip, shortName, longName, ports: ports.length })));

    const node = [...nodes.values()].find((entry) => /zq817/i.test(entry.shortName)) ?? [...nodes.values()][0];
    console.log(`\nPorts reported by ${node.ip} — "universe" is the Art-Net address each output listens on:`);
    console.table(node.ports.sort((a, b) => a.port - b.port));
    const first = node.ports.find((port) => port.port === 1);
    if (first) {
      console.log(
        `\nPORT1 listens on universe ${first.universe}. Set that as \`startUniverse\` for the zone;` +
          " consecutive universes follow it for the rest of the run."
      );
    }
    console.log("\nPut this in controller.local.json (broadcast is derived automatically if omitted):");
    console.log(JSON.stringify({ host: node.ip }, null, 2));
  }, 3000);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();

import dgram from "node:dgram";
import os from "node:os";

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

function parseArtPollReply(message) {
  if (message.length < 212 || message.toString("ascii", 0, 8) !== "Art-Net\0" || message.readUInt16LE(8) !== 0x2100) return null;
  return {
    ip: [...message.subarray(10, 14)].join("."),
    port: message.readUInt16LE(14),
    shortName: readNullTerminated(message, 26, 44),
    longName: readNullTerminated(message, 44, 108),
    portCount: message.readUInt16BE(172),
    outputUniverses: [...message.subarray(190, 194)],
  };
}

const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
const replies = new Map();
socket.on("message", (message) => {
  const reply = parseArtPollReply(message);
  if (reply) replies.set(reply.ip, reply);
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
  } else {
    console.table([...replies.values()]);
    const node = [...replies.values()].find((reply) => /zq817/i.test(reply.shortName)) ?? [...replies.values()][0];
    console.log(`\nPut this in controller.local.json (broadcast is derived automatically if omitted):`);
    console.log(JSON.stringify({ host: node.ip }, null, 2));
  }
}, 3000);

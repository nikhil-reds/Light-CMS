import dgram from "node:dgram";

function readNullTerminated(buffer, start, end) {
  const zero = buffer.indexOf(0, start);
  return buffer.subarray(start, zero === -1 || zero > end ? end : zero).toString("ascii").trim();
}

function parseArtPollReply(message) {
  if (message.length < 212 || message.toString("ascii", 0, 8) !== "Art-Net\0" || message.readUInt16LE(8) !== 0x2100) return null;
  return {
    ip: [...message.subarray(10, 14)].join("."),
    port: message.readUInt16BE(14),
    shortName: readNullTerminated(message, 26, 44),
    longName: readNullTerminated(message, 44, 108),
    portCount: message.readUInt16BE(172),
    outputUniverses: [...message.subarray(190, 194)],
  };
}

const socket = dgram.createSocket("udp4");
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
  socket.send(poll, 6454, "172.30.1.255");
});

setTimeout(() => {
  socket.close();
  if (replies.size === 0) {
    console.log("No Art-Net replies received.");
    process.exitCode = 2;
  } else {
    console.table([...replies.values()]);
  }
}, 3000);

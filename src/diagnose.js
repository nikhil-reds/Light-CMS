import { controller, zones } from "./config.js";
import { rgbChannelFrame, sendRepeatedArtDmx, solidColorFrame } from "./artnet.js";

const zone = zones.entrance;
if (!controller.host || !controller.broadcast) {
  throw new Error("Set CONTROLLER_HOST and ARTNET_BROADCAST to the ZQ817SA's actual LAN addresses before running a diagnostic.");
}
const targets = [controller.host, controller.broadcast];
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const colors = [
  { name: "red", rgb: { r: 255, g: 0, b: 0 } },
  { name: "green", rgb: { r: 0, g: 255, b: 0 } },
  { name: "blue", rgb: { r: 0, g: 0, b: 255 } },
];

async function runPhase({ label, universe, physical, createFrame }) {
  console.log(`\n${label} (wire universe ${universe}, physical port ${physical})`);
  for (const color of colors) {
    console.log(`  sending ${color.name}`);
    await sendRepeatedArtDmx({
      hosts: targets,
      universe,
      physical,
      data: createFrame(color.rgb),
      repeats: 20,
      interval: 40,
    });
    await sleep(500);
  }
  await sendRepeatedArtDmx({
    hosts: targets,
    universe,
    physical,
    data: createFrame({ r: 0, g: 0, b: 0 }),
    repeats: 5,
    interval: 40,
  });
}

const channelFrame = (rgb) => rgbChannelFrame(zone, rgb, 100);
const pixelFrame = (rgb) => solidColorFrame(zone, rgb, 100);

try {
  console.log(`ZQ817SA hardware diagnostic → ${controller.host}:6454`);
  await runPhase({ label: "A. RGB channels", universe: 1, physical: 0, createFrame: channelFrame });
  await runPhase({ label: "B. RGB channels", universe: 1, physical: 1, createFrame: channelFrame });
  await runPhase({ label: "C. RGB channels (zero-based mapping)", universe: 0, physical: 1, createFrame: channelFrame });
  await runPhase({ label: "D. UCS5603 pixel frame", universe: 1, physical: 1, createFrame: pixelFrame });
  console.log("\nDiagnostic completed; all tested outputs were sent an off frame.");
} catch (error) {
  console.error(`Diagnostic failed: ${error.message}`);
  process.exitCode = 1;
}

import { controller, controllerTargets, geometryOf, zones } from "./config.js";
import { closeArtNet, rgbChannelFrame, sendRepeatedArtDmx, solidColorFrames } from "./artnet.js";

const zone = zones.entrance;
const targets = controllerTargets();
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
// Only the zone's first universe is probed here; `npm start` drives all of them.
const pixelFrame = (rgb) => solidColorFrames(geometryOf(zone), rgb, 100)[0].data;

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
} finally {
  // Nothing keeps refreshing these frames, so the controller returns to its
  // built-in program shortly after the script ends. Run `npm start` for output
  // that is held on air.
  await closeArtNet();
}

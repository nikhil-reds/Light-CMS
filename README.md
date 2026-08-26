# ZQ817SA LED control starter

This small local dashboard sends colour commands to a ZQ817SA through Art-Net.

1. Connect the computer and the controller to the same Ethernet network and enable Art-Net on the controller.
2. Run `npm run discover`. It polls every local IPv4 subnet for Art-Net nodes and prints the ZQ817SA's verified address. Only hosts that answer an ArtPoll are reported, so a proxy-ARP reply from a gateway cannot be mistaken for the controller.
3. Save that address in `controller.local.json` at the repo root:

   ```json
   { "host": "192.168.137.108" }
   ```

   The directed broadcast address is derived from the matching local interface; set `"broadcast"` explicitly only to override it. `CONTROLLER_HOST` and `ARTNET_BROADCAST` take precedence over the file when set, e.g. `CONTROLLER_HOST=192.168.137.108 npm start`. The file is git-ignored because the address depends on the LAN.
4. Run `npm start` and open `http://localhost:3000`.

The included profile is `UCS5603` / `485`, PORT1, universe `1`. No packages are required; it uses only Node.js built-in modules. The dashboard provides three diagnostics: an RGB channel test on wire universe 1, a UCS5603 pixel-frame test, and a zero-based RGB channel test on wire universe 0. Each sends red, green, then blue and turns the output off. It sends Art-Net both directly to the controller and to the local broadcast address.

## Why the strip used to snap back to red

The ZQ817SA treats Art-Net as a live feed. When the packets stop, it decides the
console is gone and resumes the built-in program the front-panel button selects —
which is why a colour applied by a short burst faded back to red after a second
or two. The bridge now behaves like a real console: `src/stream.js` holds the
last frame for every zone and retransmits it continuously (30 Hz by default, set
`ARTNET_REFRESH_HZ` to change it), so the colour you apply stays until you apply
another one or press **Turn off**.

Two consequences worth knowing:

- Applied colours are remembered in `state.local.json` (git-ignored) and put back
  on air when the server starts, so a restart does not hand the strip back to the
  hardware default.
- The output only lives as long as `npm start` does. Stop the server and the
  controller returns to its own program after a moment. `npm run diagnose` is a
  one-shot script and behaves the same way by design.

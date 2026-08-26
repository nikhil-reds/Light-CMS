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

## Mapping a 10 m / 600-pixel run

One Art-Net universe carries 512 DMX channels — 170 RGB pixels — and the ZQ817SA accepts
up to six universes per port (manual section 4.10.3). A 600-pixel run therefore needs four:

| Universe | Pixels |
| --- | --- |
| 0 | 1–170 |
| 1 | 171–340 |
| 2 | 341–510 |
| 3 | 511–600 |

**Art-Net counts universes from zero; the controller's panel counts from one.** A panel
start universe of 1 is wire universe 0. Sending 1–4 instead of 0–3 leaves the first 170
pixels dark and pushes the last universe past the end of the port. `npm run discover` prints
the universe each of the eight ports actually listens on — use that for `startUniverse`.

The zone geometry lives in `src/config.js` and can be overridden per machine in
`controller.local.json`:

```json
{ "zones": { "entrance": { "startUniverse": 0, "pixelCount": 600, "pixelsPerUniverse": 170 } } }
```

The dashboard edits the same values live — every change goes on air immediately, and
**Save mapping as default** writes them to that file.

### Diagnostics

| Test | Question it answers |
| --- | --- |
| Hue map | Does each universe render a *mixed* colour correctly? A section showing a pure primary is losing a channel; one showing an older test colour is not updating. |
| Stale-section check | Do all sections change together? Reports frames sent per universe so a lagging section can be blamed on the bridge or the controller. |
| Universe map | Which physical section does each universe drive, and in what order? |
| Boundary probe | Does the controller pack 170 pixels per universe, as this bridge does? |
| Pixel walk | Real pixel count, direction, and where the data feed enters the run. |
| Channel sweep | Which raw DMX addresses the ICs respond to, if the pixel model itself is in doubt. |

### Ruled out — do not re-litigate

Mixed colours failing while pure red is uniform is **not** a colour-order or packing problem.
Any channel rotation turns red into blue or green in the affected sections. The frames this
bridge emits for a solid colour are byte-identical across every full universe, pixel-aligned,
with channels 511–512 padded to zero — so the data leaving the CMS is not shifting at the
seams. Suspect the transport (below) or the controller's own rendering instead.

### Transport

Art-Net is sent **unicast by default**. Sending unicast *and* directed broadcast doubled the
packet rate at a controller that has to absorb four universes 25 times a second; set
`ARTNET_TARGETS=both` (or `broadcast`) if the firmware needs it. Universes are spaced
`ARTNET_UNIVERSE_GAP_MS` (default 2) apart rather than fired back to back, because cheap
Art-Net firmware drops the tail of a burst — which looks exactly like one section of the strip
holding a stale colour. Note that sleep granularity is ~15 ms on Windows, so the real spacing
is wider and the effective refresh a little lower; both are harmless. Each universe carries its
own incrementing Art-Net sequence number so the node can detect its own drops, and
`GET /api/zones` reports frames sent per universe.

`gamma` (default 1, unchanged behaviour) lifts mid-range channels for a controller that
crushes them: `out = 255 * (in/255) ** (1/gamma)`. At 30 % brightness orange's green
component is 50 with gamma 1 and 121 with gamma 2.2. `colorOrder` also accepts an array with
one entry per universe, for a run that joins reels wired differently.

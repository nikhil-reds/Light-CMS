// Confirmed ZQ817SA network profile. The controller itself must remain set to
// UCS5603 + Output By 485 + Art-Net start universe 1 + 1 universe per port.
export const controller = {
  // Do not set this to the controller's final octet alone. 172.30.1.108 was
  // verified to be a proxy-ARP response from the HPE network gateway, not this
  // ZQ817SA. Set the controller's actual full IP once both devices share a LAN.
  host: process.env.CONTROLLER_HOST ?? "",
  // Some low-cost controllers accept only directed Art-Net broadcast. Sending to
  // both targets makes the bridge work with either unicast-only or broadcast-only firmware.
  broadcast: process.env.ARTNET_BROADCAST ?? "",
  port: 6454,
};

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

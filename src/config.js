// Change these values to match the ZQ817SA's network and Art-Net settings.
export const controller = {
  host: process.env.CONTROLLER_HOST ?? "172.30.1.108",
  // Some low-cost controllers accept only directed Art-Net broadcast. Sending to
  // both targets makes the bridge work with either unicast-only or broadcast-only firmware.
  broadcast: process.env.ARTNET_BROADCAST ?? "172.30.1.255",
  port: 6454,
};

// Universe values are zero-based Art-Net universe addresses.
// A single RGB universe can hold at most 170 pixels (510 DMX channels).
export const zones = {
  entrance: {
    name: "Entrance",
    // Confirmed ZQ817SA Art-Net start universe for PORT1.
    universe: 1,
    pixelCount: 100,
    colorOrder: "RGB",
  },
};

# ZQ817SA LED control starter

This small local dashboard sends colour commands to a ZQ817SA through Art-Net.

1. Set the controller's **full, verified** network address before starting. Example: `CONTROLLER_HOST=192.168.1.108 ARTNET_BROADCAST=192.168.1.255 npm start`. Do not use a final octet by itself. The included profile is `UCS5603` / `485`, PORT1, universe `1`.
2. Ensure the computer and controller are on the same Ethernet network and Art-Net is enabled in the controller.
3. Run `npm start`.
4. Open `http://localhost:3000`.

No packages are required; it uses only Node.js built-in modules. The dashboard provides three diagnostics: an RGB channel test on wire universe 1, a UCS5603 pixel-frame test, and a zero-based RGB channel test on wire universe 0. Each sends red, green, then blue and turns the output off. It sends Art-Net both directly to the controller and to the local broadcast address; it does not provide controller-status discovery.

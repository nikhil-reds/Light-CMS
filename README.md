# ZQ817SA LED control starter

This small local dashboard sends colour commands to a ZQ817SA through Art-Net.

1. Edit `src/config.js` with the controller IP, Art-Net universe, pixel count, and colour order. The default address is `172.30.1.108`; the included PORT1 zone uses confirmed universe `1`.
2. Ensure the computer and controller are on the same Ethernet network and Art-Net is enabled in the controller.
3. Run `npm start`.
4. Open `http://localhost:3000`.

No packages are required; it uses only Node.js built-in modules. Test with a short strip first. The dashboard has an RGB test button that sends red, green, then blue for one second each and turns the zone off. **Find output / universe** tests universes 0–31, so use it only while someone is watching the connected LEDs. It sends Art-Net both directly to the controller and to the local broadcast address; it does not provide controller-status discovery.

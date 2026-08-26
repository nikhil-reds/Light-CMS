import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The last colour applied to each zone. Kept on disk so restarting the bridge
// brings the strip straight back to it instead of dropping the output — which
// the controller would answer by reverting to its built-in red.
const STATE_FILE = fileURLToPath(new URL("../state.local.json", import.meta.url));

export function loadState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveState(state) {
  try {
    const temporary = `${STATE_FILE}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(temporary, STATE_FILE);
  } catch (error) {
    // Losing the memo is not worth failing the colour change over.
    console.warn(`Could not save last state: ${error.message}`);
  }
}

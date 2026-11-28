// Pure model for the settings panel: which config keys it exposes, how a slider
// value becomes a config override (POSTed to /api/config, applied to the whole room).

/** Slider definitions. `key` is a CONFIG key, or "REFLECT.<kind>". */
export const SETTINGS = Object.freeze([
  { group: "Sound", key: "C", label: "Speed of sound", min: 40, max: 400, step: 5, unit: "u/s", hint: "" },
  { group: "Sound", key: "PING_POWER", label: "Ping power (echo volume)", min: 0.2, max: 3, step: 0.05, unit: "×" },
  { group: "Reflectivity", key: "REFLECT.sub", label: "Submarines", min: 0, max: 1, step: 0.05 },
  { group: "Reflectivity", key: "REFLECT.rock", label: "Rocks", min: 0, max: 1, step: 0.05 },
  { group: "Reflectivity", key: "REFLECT.wreck", label: "Wrecks", min: 0, max: 1, step: 0.05 },
  { group: "Reflectivity", key: "REFLECT.fish", label: "Fish", min: 0, max: 1, step: 0.05 },
  { group: "Reflectivity", key: "REFLECT.wall", label: "Arena walls", min: 0, max: 1, step: 0.05 },
  { group: "Torpedo", key: "TORP_SPEED", label: "Torpedo speed", min: 20, max: 400, step: 5, unit: "u/s", hint: "" },
  { group: "Cooldowns", key: "PING_COOLDOWN", label: "Ping cooldown", min: 0.5, max: 10, step: 0.5, unit: "s" },
  { group: "Cooldowns", key: "TORP_COOLDOWN", label: "Torpedo cooldown", min: 2, max: 30, step: 1, unit: "s" },
]);

/** Current value of a setting in a config. */
export function readSetting(cfg, key) {
  if (key.startsWith("REFLECT.")) return cfg.REFLECT[key.slice(8)];
  if (key === "TORP_SPEED") return torpedoSpeedAt(cfg, cfg.C); // what torpedoes actually do
  return cfg[key];
}

/** The override to send for one slider. REFLECT is sent whole (merged with the current values). */
export function toOverride(cfg, key, value) {
  const v = Number(value);
  if (!Number.isFinite(v)) throw new Error(`Not a number: ${value}`);
  if (key.startsWith("REFLECT.")) return { REFLECT: { ...cfg.REFLECT, [key.slice(8)]: v } };
  // A raw speed: drop the link to the speed of sound, so supersonic is allowed.
  if (key === "TORP_SPEED") return { TORP_SPEED: v, TORP_SPEED_RATIO: null };
  return { [key]: v };
}

/** "100 u/s", "0.70", "3 s" */
export function formatSetting(def, value) {
  const digits = def.step >= 1 ? 0 : def.step >= 0.1 ? 1 : 2;
  const n = Number(value).toFixed(digits);
  return def.unit ? `${n} ${def.unit}` : n;
}

/** Torpedo speed the server will use at speed of sound C (TORP_SPEED_RATIO null = no link). */
export function torpedoSpeedAt(cfg, C) {
  return Math.min(cfg.TORP_SPEED, (cfg.TORP_SPEED_RATIO ?? Infinity) * C);
}

/** Hint lines under the speed-of-sound and torpedo sliders. */
export function speedHints(cfg, C = cfg.C) {
  const linked = cfg.TORP_SPEED_RATIO != null;
  const torp = torpedoSpeedAt(cfg, C);
  return {
    C: linked
      ? `Torpedoes are capped at ${Math.round(cfg.TORP_SPEED_RATIO * 100)}% of this (now ${Math.round(torp)} u/s). Set a torpedo speed to unlink.`
      : "Torpedo speed is set separately below.",
    TORP_SPEED: `${torp > C ? "Supersonic: it arrives before its launch is heard." : torp === C ? "Exactly the speed of sound." : `${Math.round((torp / C) * 100)}% of the speed of sound.`}${linked ? " Linked to the speed of sound until you move this." : ""}`,
  };
}

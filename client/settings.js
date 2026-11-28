// Settings panel (gear button or Esc). Changes go to the server for the whole room
// (POST /api/config) and come back to every client as state.config / full.config.

import { SETTINGS, readSetting, toOverride, formatSetting, torpedoSpeedAt } from "./lib/settings-model.js";

export function createSettings({ room, getConfig, root = document.body, onOpenChange = () => {} }) {
  const btn = document.createElement("button");
  btn.className = "gear";
  btn.title = "Settings (Esc)";
  btn.setAttribute("aria-label", "Settings");
  btn.textContent = "⚙";
  root.appendChild(btn);

  const panel = document.createElement("aside");
  panel.className = "settings panel";
  panel.hidden = true;
  panel.innerHTML = `
    <header><h2>Settings</h2><button class="close" aria-label="Close">✕</button></header>
    <p class="note">Changes apply to everyone in room <b></b>, straight away.</p>
    <div class="groups"></div>
    <footer><button class="reset">Reset to defaults</button><span class="status"></span></footer>`;
  root.appendChild(panel);
  panel.querySelector(".note b").textContent = room;
  const status = panel.querySelector(".status");
  const groups = panel.querySelector(".groups");

  const rows = new Map();
  let group = null;
  for (const def of SETTINGS) {
    if (def.group !== group) {
      group = def.group;
      const h = document.createElement("h3");
      h.textContent = group;
      groups.appendChild(h);
    }
    const row = document.createElement("label");
    row.className = "setting";
    row.innerHTML = `<span class="name"></span><input type="range"><output></output>`;
    row.querySelector(".name").textContent = def.label;
    const input = row.querySelector("input");
    Object.assign(input, { min: def.min, max: def.max, step: def.step });
    const out = row.querySelector("output");
    if (def.hint) {
      const hint = document.createElement("small");
      hint.className = "hint";
      row.appendChild(hint);
    }
    groups.appendChild(row);
    rows.set(def.key, { def, input, out, hint: row.querySelector(".hint"), editingUntil: 0 });
    input.addEventListener("input", () => {
      const r = rows.get(def.key);
      r.editingUntil = performance.now() + 1500; // don't fight the user while the server catches up
      out.textContent = formatSetting(def, input.value);
      send(toOverride(getConfig(), def.key, input.value));
    });
  }

  let timer = null;
  let pending = {};
  function send(o) {
    pending = { ...pending, ...o };
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const body = JSON.stringify(pending);
      pending = {};
      try {
        const r = await fetch(`/api/config?room=${encodeURIComponent(room)}`, { method: "POST", body });
        status.textContent = r.ok ? "applied" : `refused (${(await r.json()).error ?? r.status})`;
      } catch {
        status.textContent = "server unreachable";
      }
    }, 120);
  }

  panel.querySelector(".reset").addEventListener("click", async () => {
    try {
      const r = await fetch(`/api/config/reset?room=${encodeURIComponent(room)}`, { method: "POST" });
      status.textContent = r.ok ? "reset" : "reset failed";
      for (const r2 of rows.values()) r2.editingUntil = 0;
    } catch {
      status.textContent = "server unreachable";
    }
  });

  const setOpen = (open) => {
    panel.hidden = !open;
    btn.classList.toggle("on", open);
    onOpenChange(open);
  };
  btn.addEventListener("click", () => setOpen(panel.hidden));
  panel.querySelector(".close").addEventListener("click", () => setOpen(false));
  addEventListener("keydown", (e) => {
    if (e.code === "Escape") setOpen(panel.hidden);
  });
  // Keys typed into the panel must not steer the sub.
  panel.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.code === "Escape") setOpen(false);
  });

  return {
    get open() {
      return !panel.hidden;
    },
    /** Call when the room config changes: sliders follow it (unless being dragged). */
    refresh(cfg) {
      const now = performance.now();
      for (const { def, input, out, hint, editingUntil } of rows.values()) {
        const v = readSetting(cfg, def.key);
        if (now > editingUntil) {
          input.value = v;
          out.textContent = formatSetting(def, v);
        }
        if (hint && def.key === "C") hint.textContent = `${def.hint} Torpedo: ${Math.round(torpedoSpeedAt(cfg, Number(input.value)))} u/s.`;
      }
    },
  };
}

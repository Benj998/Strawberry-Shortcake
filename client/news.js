// "X sunk Y" popups: small, top-left, fading after NEWS_S. Used by the player and spectator pages.

import { NEWS_S } from "./state.js";

/** Shows `items` ([{at, ...}], newest last) in `el`; `textFor(item)` gives each line. */
export function renderNews(el, items, now, textFor) {
  const live = items.filter((n) => now - n.at < NEWS_S);
  const key = live.map((n) => n.at).join();
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.replaceChildren(
      ...live.map((n) => {
        const div = document.createElement("div");
        div.className = "item";
        div.textContent = textFor(n);
        div.dataset.at = n.at;
        return div;
      }),
    );
  }
  for (const div of el.children) div.classList.toggle("fading", now - Number(div.dataset.at) > NEWS_S - 0.7);
}

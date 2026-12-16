export const playtestAssetTypes = {
  "figtree-latin.woff2": "font/woff2",
  "grandstander-latin.woff2": "font/woff2",
  "jumby-logo.svg": "image/svg+xml",
} as const;

export const playtestAssetPath = "/_jumby/playtest/";

const icons = {
  close: "M6 6l12 12M18 6 6 18",
  desktop: "M3 4h18v12H3zM8 21h8M12 16v5",
  mobile: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM11 18h2",
  pause: "M8 5v14M16 5v14",
  play: "m8 4 12 8-12 8Z",
  volume: "m11 4-6 5H2v6h3l6 5ZM15 8a6 6 0 0 1 0 8M18 4a11 11 0 0 1 0 16",
  muted: "m11 4-6 5H2v6h3l6 5ZM16 9l6 6M22 9l-6 6",
  reset: "M3 10a9 9 0 1 1 2 8M3 4v6h6",
  notes: "M21 11a9 9 0 0 1-9 9H4l-2 2V11a9 9 0 0 1 18 0ZM7 9h8M7 13h5",
  levels: "m12 3 9 5-9 5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5",
  up: "m6 15 6-6 6 6",
  secondTab: "M13 3h8v8m0-8-9 9m8 2v6H4V4h6",
};

export function playtestIcon(name: keyof typeof icons, alternate = false): string {
  return `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${alternate ? ' class="alternate-icon"' : ""}><path d="${icons[name]}" /></svg>`;
}

export const playtestStyles = `
  @font-face {
    font-family: Figtree;
    src: url(${playtestAssetPath}figtree-latin.woff2) format("woff2");
    font-weight: 400 700;
    font-display: swap;
  }
  @font-face {
    font-family: Grandstander;
    src: url(${playtestAssetPath}grandstander-latin.woff2) format("woff2");
    font-weight: 800;
    font-display: swap;
  }
  :root {
    --purple: #7160ff;
    --lime: #d8ff43;
    --coral: #ff7657;
    --lavender: #e9e7ff;
    --ink: #0f0f0f;
    --deep: #0a0614;
    --border: rgb(233 231 255 / 10%);
    --strong-border: rgb(233 231 255 / 18%);
    --muted: rgb(233 231 255 / 62%);
    --faint: rgb(233 231 255 / 42%);
    --pill: 999px;
    --dock-clearance: 5.5rem;
    --gutter: clamp(0.75rem, 2vw, 1.75rem);
    color-scheme: dark;
    font: 16px / 1.5 Figtree, system-ui, sans-serif;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  :focus-visible { outline: 3px solid var(--lime); outline-offset: 2px; }
  ::selection { background: rgb(113 96 255 / 55%); }
  body {
    margin: 0;
    height: 100dvh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background:
      radial-gradient(ellipse at 80% 10%, rgb(255 118 87 / 8%), transparent 45%),
      radial-gradient(ellipse at 15% 90%, rgb(113 96 255 / 15%), transparent 55%),
      #12081f;
    color: var(--lavender);
    -webkit-font-smoothing: antialiased;
  }
  h1, h2, h3, #overlay-title {
    margin: 0;
    font: 800 1.2rem / 1.08 Grandstander, Figtree, system-ui, sans-serif;
    letter-spacing: -0.01em;
    color: #fff;
  }
  p { margin: 0; }
  a { color: inherit; }
  button, input, select, textarea { font: inherit; color: inherit; }
  .bar {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.65rem var(--gutter);
    min-height: 4.5rem;
  }
  .logo { display: block; flex-shrink: 0; }
  .slash { color: var(--faint); font-size: 1.4rem; }
  .identity, .viewport, .controls, .drawer-heading, .health {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }
  .identity { flex: 1; gap: 0.75rem; }
  .identity h1 {
    font-size: 1.15rem;
    line-height: 1.4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    flex-shrink: 0;
    border-radius: var(--pill);
    padding: 0.2rem 0.65rem;
    background: rgb(255 118 87 / 12%);
    color: #ffac96;
    font-size: 0.72rem;
    font-weight: 700;
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    gap: 0.5rem;
    min-height: 2.75rem;
    border: 0;
    border-radius: var(--pill);
    background: transparent;
    color: var(--muted);
    padding: 0.6rem 0.9rem;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
  }
  button svg { flex-shrink: 0; }
  button:disabled { opacity: 0.4; cursor: default; }
  button:where(:not(:disabled):hover) { color: #fff; background: rgb(233 231 255 / 9%); }
  button[aria-pressed="true"], button[aria-expanded="true"] {
    color: var(--lime);
    background: rgb(216 255 67 / 9%);
  }
  button.primary, .overlay button {
    color: var(--ink);
    background: var(--lime);
    padding-inline: 1.1rem;
    font-weight: 700;
  }
  button.primary:not(:disabled):hover, .overlay button:not(:disabled):hover {
    background: #e4ff85;
    box-shadow: 0 4px 20px -8px var(--lime);
  }
  button:not([aria-pressed="true"]) .alternate-icon,
  button[aria-pressed="true"]:has(.alternate-icon) svg:not(.alternate-icon) { display: none; }
  #inspector-btn { width: 2.75rem; padding: 0; }
  .health-dot {
    display: inline-block;
    flex-shrink: 0;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: #ffca76;
    box-shadow: 0 0 0 4px rgb(255 202 118 / 8%);
  }
  body:has(#inspector-btn.healthy) .health-dot {
    background: var(--lime);
    box-shadow: 0 0 0 4px rgb(216 255 67 / 8%);
  }
  body:has(#inspector-btn.error) .health-dot {
    background: var(--coral);
    box-shadow: 0 0 0 4px rgb(255 118 87 / 12%);
  }
  .workspace {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: 0.35rem var(--gutter) max(1.1rem, env(safe-area-inset-bottom));
  }
  .play-area {
    container-type: size;
    display: grid;
    place-items: center;
    flex: 1;
    min-height: 0;
    width: 100%;
  }
  .stage {
    width: 100%;
    height: 100%;
    max-width: 1600px;
    overflow: hidden;
    border-radius: 20px;
    border: 1px solid var(--strong-border);
    background: var(--deep);
    box-shadow: 0 20px 65px -30px rgb(0 0 0 / 80%);
  }
  .stage.mobile {
    position: relative;
    width: min(390px, calc(100cqw - 1rem), calc((100cqh - 0.8rem) * 390 / 844));
    height: auto;
    aspect-ratio: 390 / 844;
    padding: 25px 9px 21px;
    border: 2px solid #675773;
    border-radius: 42px;
    background: #17111e;
    box-shadow: 0 0 0 3px #231a2d, 0 28px 60px -18px rgb(0 0 0 / 80%);
  }
  .stage.mobile::before, .stage.mobile::after {
    content: "";
    position: absolute;
    left: 50%;
    translate: -50% 0;
    border-radius: var(--pill);
  }
  .stage.mobile::before { top: 9px; width: 21%; height: 7px; background: #06040b; }
  .stage.mobile::after { bottom: 8px; width: 28%; height: 4px; background: rgb(233 231 255 / 35%); }
  .screen { position: relative; height: 100%; overflow: hidden; }
  .stage.mobile .screen { border-radius: 25px; }
  iframe { display: block; border: 0; width: 100%; height: 100%; background: var(--deep); }
  .overlay {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    text-align: center;
    padding: 1.5rem;
    background: rgb(10 6 20 / 84%);
  }
  .overlay.visible { display: flex; }
  .dock {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 0.2rem;
    padding: 0.4rem;
    max-width: 100%;
    border: 1px solid var(--strong-border);
    border-radius: var(--pill);
    background: linear-gradient(150deg, #30213f, #1c122c);
    box-shadow: 0 12px 35px -12px rgb(0 0 0 / 80%), inset 0 1px rgb(233 231 255 / 4%);
  }
  .dock button { width: 2.75rem; padding: 0; }
  .viewport { gap: 0.15rem; }
  .viewport button[aria-pressed="true"] {
    background: var(--purple);
    color: #fff;
    box-shadow: 0 4px 15px -6px var(--purple);
  }
  .divider { height: 1.2rem; width: 1px; margin: 0 0.25rem; background: var(--strong-border); }
  .dock .level-trigger { width: auto; padding-inline: 0.65rem; }
  .level-trigger span {
    max-width: 9rem;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--lavender);
  }
  .level-trigger svg:last-child { width: 13px; }
  :where(.drawer, #inspector) {
    position: absolute;
    z-index: 3;
    bottom: var(--dock-clearance);
    width: min(24rem, calc(100% - 1.5rem));
    max-height: calc(100% - var(--dock-clearance) - 0.5rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    border: 1px solid var(--strong-border);
    border-radius: 24px;
    background: linear-gradient(150deg, #2a1d39, #1c122c);
    box-shadow: 0 22px 65px -12px rgb(0 0 0 / 80%);
    padding: 1.25rem;
    scrollbar-width: thin;
    scrollbar-color: #2a1d40 transparent;
  }
  #notes-panel { right: max(0.75rem, calc(50% - 16rem)); }
  #level-panel { width: min(20rem, calc(100% - 1.5rem)); left: 50%; translate: -50% 0; }
  #inspector { top: 0.35rem; right: var(--gutter); max-height: none; }
  .drawer-heading { justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
  .drawer-heading button { width: 2rem; min-height: 2rem; padding: 0; }
  #inspector h3 { font-size: 0.95rem; margin: 1.5rem 0 0.7rem; }
  .form { display: grid; gap: 0.85rem; margin-top: 0.8rem; }
  .form label { display: block; font-size: 0.87rem; font-weight: 600; }
  .form :is(input, textarea, select) {
    display: block;
    width: 100%;
    margin-top: 0.45rem;
    padding: 0.75rem 0.9rem;
    border: 1px solid var(--strong-border);
    border-radius: 16px;
    background: rgb(10 6 20 / 50%);
    color: var(--lavender);
    font-weight: 400;
  }
  .form input { border-radius: var(--pill); }
  .form textarea { margin-top: 0; resize: vertical; min-height: 6rem; max-height: 14rem; }
  .form :is(input, textarea, select):focus-visible { outline: 2px solid var(--purple); }
  .form textarea::placeholder { color: var(--faint); }
  .form > .primary, .form > .controls { justify-self: end; }
  .controls { flex-wrap: wrap; }
  .controls button:not(.primary, .overlay button) {
    border: 1px solid var(--strong-border);
    color: var(--lavender);
    font-size: 0.8rem;
  }
  .health { margin-bottom: 1rem; padding-inline-start: 0.25rem; }
  .hint { color: var(--muted); font-size: 0.8rem; }
  .dev-toggles { display: grid; gap: 0.5rem; font-size: 0.87rem; }
  .dev-toggles label { display: flex; align-items: center; gap: 0.4rem; cursor: pointer; }
  input[type="checkbox"] { accent-color: var(--lime); }
  #log { font: 0.75rem / 1.5 ui-monospace, monospace; }
  #clear-log-btn { margin-bottom: 0.65rem; }
  .entry { padding: 0.65rem 0; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
  .tag { color: #c4b5fd; font-weight: 600; }
  .tag.warn { color: #ffca76; }
  #playtest-feedback {
    position: absolute;
    z-index: 4;
    top: 0.25rem;
    left: 50%;
    translate: -50% 0;
    width: max-content;
    max-width: calc(100% - 2rem);
    padding: 0.7rem 1.1rem;
    border: 1px solid rgb(255 118 87 / 25%);
    border-radius: 16px;
    background: #392334;
    color: #ffd1c6;
    font-size: 0.85rem;
    box-shadow: 0 18px 40px -18px rgb(0 0 0 / 70%);
    pointer-events: none;
  }
  #playtest-feedback:empty { opacity: 0; }
  @media (max-width: 600px) {
    :root { --gutter: 0.5rem; --dock-clearance: 5rem; }
    .bar { gap: 0.55rem; min-height: 4rem; padding-inline: 0.75rem; }
    .logo { width: 64px; height: auto; }
    .identity { gap: 0.4rem; }
    .identity h1 { font-size: 0.95rem; }
    .badge { font-size: 0.62rem; padding-inline: 0.4rem; }
    .workspace { gap: 0.75rem; padding-bottom: max(0.75rem, env(safe-area-inset-bottom)); }
    .stage:not(.mobile) { border-radius: 16px; }
    .dock { gap: 0; padding: 0.3rem; }
    .dock button, .dock .level-trigger { width: clamp(2rem, 12vw, 2.5rem); padding: 0; }
    .divider { margin-inline: 0.15rem; }
    .level-trigger span, .level-trigger svg:last-child { display: none; }
    :where(.drawer, #inspector) { padding: 1rem; }
  }
  @media (max-height: 500px) and (orientation: landscape) {
    :root { --dock-clearance: 3.5rem; }
    .bar { min-height: 3rem; padding-block: 0.25rem; }
    .logo { width: 64px; height: auto; }
    .workspace { gap: 0.5rem; padding-bottom: 0.5rem; }
    .dock { padding: 0.15rem; }
    .dock button { min-height: 2rem; }
  }
`;

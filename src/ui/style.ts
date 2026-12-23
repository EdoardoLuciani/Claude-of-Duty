/** Injected native-menu/overlay stylesheet; gameplay HUD presentation is Pixi-owned.
 * --k uniformly fits the 1920x1080 reference in both viewport axes; --u is a 4 px grid.
 * Tabular type, semantic accents and tight+wide shadows preserve scene contrast.
 */

const CSS = `
.ow-hud, .ow-hud * { margin:0; padding:0; box-sizing:border-box; }

.ow-hud {
  --k: 1;
  --u: calc(4px * var(--k));

  /* Theme tokens (--ui-*) are declared on :root in index.html. */
  --bg:    var(--ui-bg);
  --panel: var(--ui-panel);
  --panel-2: var(--ui-panel-2);
  --ink:   var(--ui-ink);
  --ink-2: var(--ui-ink-2);
  --ink-3: var(--ui-ink-3);
  --muted: var(--ui-muted);
  --hair:  var(--ui-line);
  --hair-2:var(--ui-line-2);

  --accent: var(--ui-accent);
  --accent-hi: var(--ui-accent-hi);
  --accent-ink: var(--ui-accent-ink);
  --red:   #ff3f31;
  --enemy: #ff7a63;
  --ok:    #a8e86a;

  --sh: 0 1px 2px rgba(0,0,0,.92), 0 0 calc(10px * var(--k)) rgba(0,0,0,.45);

  /* Symmetric synthesized outlines. An offset drop-shadow is a web-overlay
     tell and it fights whatever direction the scene key light comes from; a
     ring of eight equal-radius hard shadows reads as a drawn outline and is
     direction-free. Each is paired with one tight soft shadow for the seat. */
  --oc: #080c10;
  --o1:
    calc(1.5px * var(--k)) 0 0 var(--oc), calc(-1.5px * var(--k)) 0 0 var(--oc),
    0 calc(1.5px * var(--k)) 0 var(--oc), 0 calc(-1.5px * var(--k)) 0 var(--oc),
    calc(1.1px * var(--k)) calc(1.1px * var(--k)) 0 var(--oc),
    calc(-1.1px * var(--k)) calc(1.1px * var(--k)) 0 var(--oc),
    calc(1.1px * var(--k)) calc(-1.1px * var(--k)) 0 var(--oc),
    calc(-1.1px * var(--k)) calc(-1.1px * var(--k)) 0 var(--oc);
  --o2:
    calc(2px * var(--k)) 0 0 var(--oc), calc(-2px * var(--k)) 0 0 var(--oc),
    0 calc(2px * var(--k)) 0 var(--oc), 0 calc(-2px * var(--k)) 0 var(--oc),
    calc(1.45px * var(--k)) calc(1.45px * var(--k)) 0 var(--oc),
    calc(-1.45px * var(--k)) calc(1.45px * var(--k)) 0 var(--oc),
    calc(1.45px * var(--k)) calc(-1.45px * var(--k)) 0 var(--oc),
    calc(-1.45px * var(--k)) calc(-1.45px * var(--k)) 0 var(--oc);
  /* outline + tight soft seat, no directional offset */
  --sh-o1: var(--o1), 0 0 calc(4px * var(--k)) rgba(3,6,9,.8);
  --sh-o2: var(--o2), 0 0 calc(5px * var(--k)) rgba(3,6,9,.85);

  --ff: var(--ui-font);
  --fd: var(--ui-font-display);
  --fm: var(--ui-font-mono);

  position: fixed; inset: 0;
  pointer-events: none;
  z-index: 10;
  font-family: var(--ff);
  font-weight: 600;
  color: var(--ink);
  letter-spacing:.06em;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1, "lnum" 1;
  -webkit-font-smoothing: antialiased;
  text-transform: uppercase;
  overflow: hidden;
  contain: layout style;
  user-select: none;
}


.ow-layer { position:absolute; inset:0; }
/* Native modal overlays: drop UA dialog chrome; each overlay draws its own scrim. */
.ow-dialog {
  border:0; color:inherit; /* .ow-hud * already resets margin/padding. */
  width:auto; height:auto; max-width:none; max-height:none;
}
.ow-dialog::backdrop { background:transparent; }
/* ================================================================== menu */
.ow-menu {
  position:absolute; inset:0; pointer-events:auto;
  display:flex; flex-direction:column; overflow:auto;
  background: linear-gradient(105deg, color-mix(in srgb, var(--bg) 92%, transparent) 0%, color-mix(in srgb, var(--bg) 78%, transparent) 46%, color-mix(in srgb, var(--bg) 55%, transparent) 100%);
  backdrop-filter: blur(calc(9px * var(--k))) saturate(.7) brightness(.8);
  opacity:0; will-change: opacity;
}
/* Rail (title, tabs, Resume) beside one fixed-height page; short viewports scroll. */
.ow-menu-layout {
  display:grid; grid-template-columns: minmax(240px, calc(300px * var(--k))) minmax(0, calc(900px * var(--k)));
  gap: max(28px, calc(48px * var(--k)));
  width:100%; max-width: max(1100px, calc(1300px * var(--k)));
  padding:24px; margin:auto; flex-shrink:0;
}
.ow-menu-rail {
  display:flex; flex-direction:column; align-self:center;
  --rail-pad: calc(var(--u) * 4.5); --rail-line: calc(2px * var(--k));
  padding-left: var(--rail-pad);
  border-left: var(--rail-line) solid var(--accent);
}
.ow-menu h1 {
  font-family: var(--fd);
  font-size: max(36px, calc(46px * var(--k))); font-weight:700; letter-spacing:.2em;
  text-shadow: 0 2px 6px rgba(0,0,0,.8);
}
.ow-tabs { display:flex; flex-direction:column; margin: calc(var(--u) * 8) 0; }
.ow-tab {
  appearance:none; border:0; background:transparent; text-align:left; cursor:pointer;
  font-family:var(--fd); font-weight:700; text-transform:uppercase;
  font-size:max(18px, calc(22px * var(--k))); letter-spacing:.18em; color: var(--ink-2);
  padding: calc(var(--u) * 2.2) calc(var(--u) * 3);
  /* The selected tab's marker sits on the rail line. */
  margin-left: calc(-1 * (var(--rail-pad) + var(--rail-line)));
  border-left: var(--rail-line) solid transparent;
  transition: color .12s, background .12s, border-color .12s;
}
.ow-tab:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 5%, transparent); }
.ow-tab.on {
  color: var(--ink); border-left-color: var(--ink);
  background: linear-gradient(to right, color-mix(in srgb, var(--accent) 18%, transparent), transparent);
}
.ow-menu-rail .ow-btn { align-self:flex-start; }
.ow-menu-rail .ow-btn + .ow-btn { margin-top: calc(var(--u) * 3); }
.ow-menu-pages {
  min-width:0; height: min(calc(840px * var(--k)), calc(100vh - 48px)); min-height:420px;
  background:var(--panel); border:1px solid var(--hair);
}
.ow-page { height:100%; overflow:auto; padding: max(20px, calc(28px * var(--k))) max(22px, calc(32px * var(--k))); }
.ow-page-head {
  display:flex; align-items:center; justify-content:space-between; gap:16px;
  padding-bottom: calc(var(--u) * 3); margin-bottom: calc(var(--u) * 1);
  border-bottom: 1px solid var(--hair);
}
.ow-page-head h2 { font-family:var(--fd); font-size:max(24px, calc(28px * var(--k))); letter-spacing:.16em; }
.ow-page-note {
  font-size:max(14px, calc(14px * var(--k))); line-height:1.5; color:var(--muted);
  text-transform:none; letter-spacing:.02em; margin: calc(var(--u) * 3) 0 calc(var(--u) * 1);
}
.ow-row {
  display:flex; align-items:center; justify-content:space-between;
  gap: calc(var(--u) * 4); padding: calc(var(--u) * 2.6) 0;
  border-bottom: 1px solid var(--hair-2);
}
.ow-row > .name {
  flex:1 1 auto; min-width:0; letter-spacing:.2em; color: var(--ink);
  font-size:max(13px, calc(13px * var(--k)));
}
.ow-row > .name .detail {
  margin-top:4px; font-size:max(13px, calc(13px * var(--k)));
  letter-spacing:.02em; text-transform:none; color:var(--muted);
}
.ow-row > .val {
  font-family: var(--fm); font-size:max(13px, calc(12px * var(--k))); color: var(--accent);
  letter-spacing:.04em; min-width: max(56px, calc(56px * var(--k))); text-align:right;
}
.ow-seg { display:flex; gap:0; flex:none; }
.ow-seg button {
  appearance:none; border:1px solid var(--hair); border-right:0; background:color-mix(in srgb, var(--ink) 3%, transparent);
  color: var(--ink-2); font-family:var(--ff); font-weight:600; text-transform:uppercase;
  font-size:max(11px, calc(11px * var(--k))); letter-spacing:.16em;
  padding: calc(var(--u) * 1.5) calc(var(--u) * 2.6);
  cursor:pointer; position:relative; transition: color .12s, background .12s;
}
.ow-seg button:last-child { border-right:1px solid var(--hair); }
.ow-seg button:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 7%, transparent); }
.ow-seg button.on { color:var(--bg); background: var(--ink); }
.ow-slider { position:relative; flex:none; width: max(160px, calc(260px * var(--k))); height: max(16px, calc(18px * var(--k))); }
.ow-slider .track {
  position:absolute; left:0; right:0; top:50%; height: calc(2px * var(--k));
  transform: translateY(-50%); background: color-mix(in srgb, var(--ink) 16%, transparent);
}
.ow-slider .fill {
  position:absolute; left:0; top:50%; height: calc(2px * var(--k));
  transform: translateY(-50%); background: var(--accent);
}
.ow-slider .knob {
  position:absolute; top:50%; width: calc(10px * var(--k)); height: calc(10px * var(--k));
  background: var(--accent); transform: translate(-50%,-50%) rotate(45deg);
  box-shadow: 0 0 calc(6px * var(--k)) color-mix(in srgb, var(--accent) 50%, transparent);
}
.ow-slider input {
  position:absolute; inset:0; width:100%; height:100%; margin:0;
  appearance:none; background:transparent; cursor:pointer; opacity:0;
}
.ow-btn {
  appearance:none; border:1px solid var(--hair); background: color-mix(in srgb, var(--ink) 4%, transparent);
  color: var(--ink); font-family: var(--ff); font-weight:600; text-transform:uppercase;
  font-size:max(12px, calc(11px * var(--k))); letter-spacing:.2em;
  padding: calc(var(--u) * 2.2) calc(var(--u) * 6);
  cursor:pointer; transition: background .12s, border-color .12s;
}
.ow-btn:hover { background: color-mix(in srgb, var(--ink) 10%, transparent); border-color: color-mix(in srgb, var(--ink) 40%, transparent); }
.ow-btn.primary { background: var(--accent); border-color: var(--accent); color:var(--accent-ink); }
.ow-btn.primary:hover { background:var(--accent-hi); }
.ow-btn.small { padding: calc(var(--u) * 1.3) calc(var(--u) * 2.8); }
.ow-menu :focus-visible { outline:2px solid var(--accent); outline-offset:4px; }
.ow-menu .ow-tab:focus-visible { outline-offset:-2px; }
.ow-menu .ow-page:focus-visible { outline-offset:-4px; }
.ow-menu .ow-slider:has(input:focus-visible) { outline:2px solid var(--accent); outline-offset:6px; }
.ow-controls-groups {
  display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:20px 28px; margin:16px 0;
  text-transform:none; letter-spacing:.02em;
}
.ow-controls-groups h3 { font-size:max(14px, calc(14px * var(--k))); color:var(--accent); margin-bottom:8px; }
.ow-control {
  display:grid; grid-template-columns:minmax(0, .65fr) minmax(0, 1fr); gap:12px;
  padding:6px 0; border-top:1px solid var(--hair-2);
  font-size:max(14px, calc(14px * var(--k))); line-height:1.4;
}
.ow-control dt { color:var(--ink); font-weight:800; }
.ow-control dd { color:var(--muted); }
.ow-control dt, .ow-control dd { overflow-wrap:anywhere; }

@media (max-width:1100px) {
  .ow-controls-groups { grid-template-columns:minmax(0, 1fr); }
}
@media (max-width:800px) {
  .ow-menu-layout { grid-template-columns:minmax(0, 1fr); }
  .ow-tabs { margin: 16px 0; }
  .ow-menu-pages { height:auto; min-height:0; }
}
@media (max-width:560px) {
  .ow-menu-layout { padding:16px; }
  .ow-row { flex-wrap:wrap; }
  .ow-slider { width:100%; }
}

/* ============================================================= game over */
.ow-gameover {
  position:absolute; inset:0; z-index:20; pointer-events:none;
  display:flex; align-items:center; justify-content:center;
  background:
    radial-gradient(circle at 50% 44%, rgba(8,10,12,.18) 0%, rgba(3,4,5,.76) 72%),
    linear-gradient(to bottom, rgba(0,0,0,.12), rgba(0,0,0,.68));
  backdrop-filter: blur(calc(2px * var(--k))) saturate(.62);
  opacity:0; will-change:opacity,transform;
}
.ow-gameover-panel { width:min(max(440px, calc(560px * var(--k))), calc(100% - 32px)); text-align:center; }
.ow-gameover-eyebrow {
  font-size:max(11px, calc(10px * var(--k))); letter-spacing:.52em; color:var(--red);
  text-shadow:var(--sh-o1); margin-bottom:calc(var(--u) * 3);
}
.ow-gameover-title {
  font-family:var(--fd); font-size:max(32px, calc(54px * var(--k))); font-weight:700;
  letter-spacing:.16em; line-height:1; text-shadow:var(--sh-o2);
}
.ow-gameover-rule {
  width:min(calc(260px * var(--k)), 100%); height:1px; margin:calc(var(--u) * 5) auto calc(var(--u) * 3);
  background:linear-gradient(to right, transparent, rgba(255,63,49,.8), transparent);
}
.ow-gameover-sub {
  font-size:max(11px, calc(10px * var(--k))); letter-spacing:.3em; color:var(--ink-2);
  margin-bottom:calc(var(--u) * 7); text-shadow:var(--sh);
}

/* ============================================================== market */
/* A fixed-size panel of three full-height columns: items | gun over attachments | stats over price.
 * The item and stat lists scroll on their own when a viewport is too short. Text floors near 11px. */
.ow-market {
  --t: max(11px, calc(13px * var(--k))); --t-s: max(10.5px, calc(11.5px * var(--k)));
  position:absolute; inset:0; z-index:18; pointer-events:none;
  display:flex; align-items:center; justify-content:center;
  background: radial-gradient(circle at 50% 42%, rgba(6,8,10,.42) 0%, rgba(2,3,5,.78) 100%);
  backdrop-filter: blur(calc(3px * var(--k))) saturate(.8) brightness(.72);
  font-size:var(--t); font-weight:400; line-height:1.35; letter-spacing:0; text-transform:none;
  opacity:0; will-change:opacity;
}
:where(.ow-market) button { font:inherit; color:inherit; letter-spacing:inherit; text-transform:inherit; background:none; border:1px solid var(--hair); cursor:pointer; }
:where(.ow-market) button:disabled { opacity:.4; cursor:default; }
.ow-market :is(button, .ow-market-card, .ow-market-inspect-canvas):focus-visible, .ow-market-chip:has(:focus-visible) { outline:2px solid var(--accent); outline-offset:-2px; }
.ow-market [hidden] { display:none; }
.ow-market-panel {
  width:max(1160px, calc(1500px * var(--k))); max-width:96%; height:max(690px, calc(940px * var(--k))); max-height:calc(100% - var(--u) * 10);
  display:flex; flex-direction:column; background:var(--panel); border:1px solid var(--hair);
  box-shadow: 0 0 0 calc(1px * var(--k)) rgba(0,0,0,.55), 0 calc(18px * var(--k)) calc(50px * var(--k)) rgba(0,0,0,.6);
}
.ow-market-head { flex-shrink:0; display:flex; align-items:center; gap:calc(var(--u) * 6); padding:calc(var(--u) * 3) calc(var(--u) * 5); border-bottom:1px solid var(--hair); }
.ow-market-title { font:700 max(18px, calc(26px * var(--k)))/1.1 var(--fd); }
.ow-market-title:focus { outline:none; } /* Neutral initial focus, not a control. */
.ow-market-wave { font-size:var(--t-s); color:var(--muted); }
.ow-market-hint { flex:1; text-align:right; color:var(--muted); }
.ow-market-cred { display:flex; align-items:baseline; gap:.6em; white-space:nowrap; }
.ow-market-cred b { font:700 max(20px, calc(28px * var(--k)))/1.1 var(--fd); color:var(--accent); }
.ow-market-cred i { font-style:normal; font-size:var(--t-s); color:var(--muted); }
.ow-market-cred-after { font-family:var(--fm); }
.ow-market-cred-after.short { color:var(--enemy); }
.ow-market-skip { padding:calc(var(--u) * 2) calc(var(--u) * 5); background:var(--panel-2); font-weight:600; white-space:nowrap; }
.ow-market-skip:hover, .ow-market-build-reset:hover { border-color:var(--accent); }
.ow-market-skip kbd { margin-left:.6em; font:inherit; color:var(--muted); }

.ow-market-body { flex:1; min-height:0; display:grid; grid-template-columns:max(230px, calc(350px * var(--k))) minmax(0, 1fr) max(320px, calc(430px * var(--k))); }
.ow-market-body > * { min-width:0; min-height:0; }
.ow-market-sec-l { font-weight:600; font-size:var(--t-s); letter-spacing:.06em; text-transform:uppercase; color:var(--muted); }
.ow-market-catalog { overflow:auto; padding:calc(var(--u) * 3); border-right:1px solid var(--hair); }
.ow-market-catalog .ow-market-sec-l { margin:calc(var(--u) * 3) 0 calc(var(--u) * 1.5) calc(var(--u) * 2); }
.ow-market-catalog .ow-market-sec-l:first-child { margin-top:0; }
.ow-market-card { display:grid; grid-template-columns:calc(44px * var(--k)) minmax(0, 1fr) auto; align-items:center; gap:calc(var(--u) * 2.5); min-height:calc(54px * var(--k)); padding:calc(var(--u) * 1) calc(var(--u) * 2); border-left:calc(3px * var(--k)) solid transparent; cursor:pointer; }
.ow-market-card:hover { background:color-mix(in srgb, var(--ink) 4%, transparent); }
.ow-market-card.inspecting { border-left-color:var(--accent); background:color-mix(in srgb, var(--accent) 14%, transparent); }
.ow-market-icon svg { display:block; width:100%; height:calc(30px * var(--k)); }
.ow-market-name { font-weight:600; }
.ow-market-stock { display:flex; align-items:center; gap:.6em; font-size:var(--t-s); color:var(--muted); white-space:nowrap; }
.ow-market-pips { display:flex; gap:2px; }
.ow-market-pips i { width:max(5px, calc(7px * var(--k))); aspect-ratio:1; background:color-mix(in srgb, var(--ink) 20%, transparent); }
.ow-market-pips i.on { background:var(--accent); }
.ow-market-bar { width:calc(50px * var(--k)); height:max(3px, calc(5px * var(--k))); background:color-mix(in srgb, var(--ink) 20%, transparent); }
.ow-market-bar i { display:block; height:100%; background:var(--accent); transform-origin:left; transform:scaleX(0); }
.ow-market-cost { font-family:var(--fm); color:var(--muted); }
.ow-market-cost.owned { font-family:inherit; font-weight:600; color:var(--accent); }
.ow-market-buy { display:flex; gap:.6em; padding:calc(var(--u) * 1.2) calc(var(--u) * 2.5); border-color:color-mix(in srgb, var(--accent) 60%, transparent); color:var(--accent); font-weight:600; }
.ow-market-buy b { font-family:var(--fm); font-weight:400; }
.ow-market-buy:hover:enabled { background:var(--accent); color:var(--accent-ink); }

.ow-market-inspection { display:flex; flex-direction:column; }
/* The backdrop shows through the transparent 3D canvas, so models and artwork share it. */
.ow-market-inspect-view { position:relative; flex:1; min-height:0; background:#10151b; }
.ow-market-inspect-canvas, .ow-market-inspect-art { position:absolute; inset:0; display:block; }
.ow-market-inspect-canvas { width:100%; height:100%; touch-action:none; cursor:grab; }
.ow-market-inspect-canvas:active { cursor:grabbing; }
.ow-market-inspect-art { width:min(70%, calc(480px * var(--k))); height:auto; margin:auto; }
.ow-market-inspect-head { position:absolute; z-index:1; top:calc(var(--u) * 3); left:calc(var(--u) * 4); max-width:60%; color:var(--muted); pointer-events:none; }
.ow-market-inspect-title { font:700 max(17px, calc(24px * var(--k)))/1.1 var(--fd); color:var(--ink); }
.ow-market-inspect-3d { position:absolute; inset:0; display:flex; flex-direction:column; justify-content:space-between; align-items:flex-end; padding:calc(var(--u) * 3); pointer-events:none; }
.ow-market-inspect-tools { display:flex; gap:calc(var(--u) * 1); }
.ow-market-inspect-tools button { pointer-events:auto; padding:calc(var(--u) * 1) calc(var(--u) * 2); background:var(--panel); font-size:var(--t-s); color:var(--muted); }
.ow-market-inspect-tools button:hover { color:var(--ink); }
.ow-market-inspect-help { font-size:var(--t-s); color:var(--muted); }
.ow-market-parts { flex-shrink:0; display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:calc(var(--u) * 3); padding:calc(var(--u) * 3) calc(var(--u) * 4) calc(var(--u) * 4); border-top:1px solid var(--hair); }
.ow-market-build-slot .ow-market-sec-l { margin-bottom:calc(var(--u) * 1.5); }
.ow-market-chip { position:relative; display:flex; justify-content:space-between; gap:.6em; margin-bottom:-1px; padding:calc(var(--u) * 1.7) calc(var(--u) * 2.5); border:1px solid var(--hair); white-space:nowrap; cursor:pointer; }
.ow-market-chip span { overflow:hidden; text-overflow:ellipsis; }
.ow-market-chip b { font-family:var(--fm); font-weight:400; color:var(--muted); }
.ow-market-chip input { position:absolute; opacity:0; pointer-events:none; }
.ow-market-chip:hover { z-index:1; border-color:color-mix(in srgb, var(--accent) 55%, transparent); }
.ow-market-chip:has(:checked) { z-index:1; border-color:var(--accent); background:color-mix(in srgb, var(--accent) 14%, transparent); }
.ow-market-chip:has(:checked), .ow-market-chip:has(:checked) b { color:var(--accent); }
.ow-market-chip:has(:disabled) { opacity:.35; cursor:not-allowed; }

.ow-market-build { display:flex; flex-direction:column; border-left:1px solid var(--hair); }
.ow-market-build-stats { flex:1; min-height:0; overflow:auto; padding:calc(var(--u) * 2) calc(var(--u) * 4); }
.ow-market-details { display:grid; grid-template-columns:1fr auto; }
.ow-market-details > * { padding:calc(var(--u) * 1.5) 0; border-bottom:1px solid var(--hair-2); }
.ow-market-details dt { color:var(--muted); }
.ow-market-details dd { text-align:right; font-family:var(--fm); }
.ow-market-stats { width:100%; table-layout:fixed; border-collapse:collapse; }
.ow-market-stats thead th { width:23%; }
.ow-market-stats thead th:first-child, .ow-market-stats thead th:last-child { width:27%; }
.ow-market-stats caption { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; } /* Column heads say it; kept for screen readers. */
.ow-market-stats th, .ow-market-stats td { padding:calc(var(--u) * .85) 0 calc(var(--u) * .85) calc(var(--u) * 2); text-align:right; font-weight:400; white-space:nowrap; border-bottom:1px solid var(--hair-2); }
.ow-market-stats th { color:var(--muted); }
.ow-market-stats th:first-child { padding-left:0; text-align:left; }
.ow-market-stats tbody th[title] { cursor:help; }
.ow-market-stats .ow-market-stat-group th { padding-top:calc(var(--u) * 2.6); font-weight:600; color:var(--ink); }
.ow-market-stats td { font-family:var(--fm); }
.ow-market-stats .ow-market-stat-text td { font-family:inherit; }
.ow-market-stats .ow-market-stat-owned { color:var(--ink-2); }
.ow-market-stats tr.changed .ow-market-stat-draft { font-weight:700; }
.ow-market-stats td.ow-market-stat-delta:last-child { padding-left:.6em; text-align:left; font-family:inherit; font-size:var(--t-s); }
.ow-market-stats tr.better .ow-market-stat-delta { color:var(--ok); }
.ow-market-stats tr.worse .ow-market-stat-delta { color:var(--enemy); }
.ow-market-build-pay { flex-shrink:0; padding:calc(var(--u) * 3) calc(var(--u) * 4); border-top:1px solid var(--hair); background:var(--panel-2); color:var(--muted); }
.ow-market-build-total { display:flex; justify-content:space-between; align-items:baseline; font-weight:600; color:var(--ink); }
.ow-market-build-total b { font:700 max(17px, calc(24px * var(--k)))/1.1 var(--fd); color:var(--accent); }
.ow-market-build-actions { display:flex; gap:calc(var(--u) * 2); margin:calc(var(--u) * 2) 0; }
.ow-market-confirm { flex:1; padding:calc(var(--u) * 2.6); border-color:transparent; background:var(--accent); color:var(--accent-ink); font-weight:700; }
.ow-market-confirm:hover:enabled { background:var(--accent-hi); }
.ow-market-build-reset { padding:0 calc(var(--u) * 5); color:var(--ink); }
@media (max-width:1150px) {
  .ow-market-parts { grid-template-columns:repeat(2, minmax(0, 1fr)); }
}
@media (max-width:900px) {
  .ow-market-body { display:block; overflow:auto; }
  .ow-market-inspect-view { flex:none; height:40vh; }
}

`;

let installed = false;

export function installStyles(): void {
  if (installed && document.getElementById('ow-ui-style')) return;
  const s = document.createElement('style');
  s.id = 'ow-ui-style';
  s.textContent = CSS;
  document.head.appendChild(s);
  installed = true;
}

export function removeStyles(): void {
  document.getElementById('ow-ui-style')?.remove();
  installed = false;
}

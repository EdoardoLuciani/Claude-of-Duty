import type { Engine } from '../core/engine.ts';
import { DEG } from '../core/math.ts';
import { HOLD_TUNING } from '../weapons/attachment-rules.ts';
import { RECOIL, SPREAD_MODS, STANCE_BRACE, SWAY_TUNING } from '../weapons/defs.ts';

interface SkillParam {
  readonly key: string;
  readonly group: string;
  readonly label: string;
  readonly hint: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  readonly decimals: number;
  /** Reference points: someone who never shot a gun, current game default, and a top-tier
   * SEAL Team Six / DEVGRU operator. */
  readonly novice: number;
  readonly current: number;
  readonly seal6: number;
  get(): number;
  set(v: number): void;
}

const PARAMS: readonly SkillParam[] = [
  // ---- Recoil control & hold ----
  {
    key: 'controlShouldered',
    group: 'Recoil Control & Hold',
    label: 'ADS shoulder control',
    hint: 'Momentum absorbed linearly at ADS instead of flipping muzzle up',
    min: 0.25,
    max: 0.85,
    step: 0.01,
    decimals: 2,
    novice: 0.38,
    current: 0.62,
    seal6: 0.78,
    get: (): number => RECOIL.controlShouldered,
    set: (v): void => {
      RECOIL.controlShouldered = v;
    },
  },
  {
    key: 'controlUnshouldered',
    group: 'Recoil Control & Hold',
    label: 'Hip linear control',
    hint: 'Momentum absorbed linearly at hip',
    min: 0.15,
    max: 0.7,
    step: 0.01,
    decimals: 2,
    novice: 0.22,
    current: 0.42,
    seal6: 0.58,
    get: (): number => RECOIL.controlUnshouldered,
    set: (v): void => {
      RECOIL.controlUnshouldered = v;
    },
  },
  {
    key: 'pushStiffness',
    group: 'Recoil Control & Hold',
    label: 'Shoulder stiffness',
    hint: 'Braced shoulder resistance against rearward shove (drives travel & return)',
    min: 4000,
    max: 30000,
    step: 500,
    unit: ' N/m',
    decimals: 0,
    novice: 6000,
    current: 14000,
    seal6: 24000,
    get: (): number => HOLD_TUNING.pushStiffness,
    set: (v): void => {
      HOLD_TUNING.pushStiffness = v;
    },
  },
  {
    key: 'riseScale',
    group: 'Recoil Control & Hold',
    label: 'Grip yield (climb)',
    hint: 'Muzzle climb per N·m·s of torque (lower = stronger wrist/grip lock)',
    min: 0.3,
    max: 1.3,
    step: 0.01,
    decimals: 2,
    novice: 1.05,
    current: 0.67,
    seal6: 0.45,
    get: (): number => HOLD_TUNING.riseScale,
    set: (v): void => {
      HOLD_TUNING.riseScale = v;
    },
  },
  {
    key: 'handTorqueBase',
    group: 'Recoil Control & Hold',
    label: 'Support-hand leverage',
    hint: 'How strongly the support hand fights muzzle flip',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    decimals: 2,
    novice: 0.35,
    current: 0.65,
    seal6: 0.82,
    get: (): number => HOLD_TUNING.handTorqueBase,
    set: (v): void => {
      HOLD_TUNING.handTorqueBase = v;
    },
  },

  // ---- Recovery & scatter ----
  {
    key: 'rotRecovery',
    group: 'Recovery & Scatter',
    label: 'Active recovery rate',
    hint: 'Muscle speed pulling sights back down (Hz at 1 kg·m²)',
    min: 2,
    max: 12,
    step: 0.2,
    unit: ' Hz',
    decimals: 1,
    novice: 3.2,
    current: 6,
    seal6: 9,
    get: (): number => HOLD_TUNING.rotRecovery,
    set: (v): void => {
      HOLD_TUNING.rotRecovery = v;
    },
  },
  {
    key: 'restabilize',
    group: 'Recovery & Scatter',
    label: 'Restabilize factor',
    hint: 'Exponential return rate multiplier on both recoil axes',
    min: 0.25,
    max: 1.2,
    step: 0.02,
    decimals: 2,
    novice: 0.38,
    current: 0.6,
    seal6: 0.85,
    get: (): number => RECOIL.restabilize,
    set: (v): void => {
      RECOIL.restabilize = v;
    },
  },
  {
    key: 'side',
    group: 'Recovery & Scatter',
    label: 'Sideways wander',
    hint: 'Random lateral muzzle swing as a share of rise',
    min: 0.05,
    max: 0.8,
    step: 0.01,
    decimals: 2,
    novice: 0.6,
    current: 0.35,
    seal6: 0.18,
    get: (): number => RECOIL.side,
    set: (v): void => {
      RECOIL.side = v;
    },
  },
  {
    key: 'rollShare',
    group: 'Recovery & Scatter',
    label: 'Torsional roll',
    hint: 'Gun roll per sideways swing',
    min: 0,
    max: 4,
    step: 0.1,
    decimals: 1,
    novice: 3.2,
    current: 2,
    seal6: 1,
    get: (): number => RECOIL.rollShare,
    set: (v): void => {
      RECOIL.rollShare = v;
    },
  },
  {
    key: 'jitter',
    group: 'Recovery & Scatter',
    label: 'Shot-to-shot jitter',
    hint: 'Per-shot kick inconsistency',
    min: 0,
    max: 0.15,
    step: 0.005,
    decimals: 3,
    novice: 0.1,
    current: 0.03,
    seal6: 0.015,
    get: (): number => RECOIL.jitter,
    set: (v): void => {
      RECOIL.jitter = v;
    },
  },

  // ---- Stance & presentation ----
  {
    key: 'braceCrouch',
    group: 'Stance & Presentation',
    label: 'Crouch recoil brace',
    hint: 'Muzzle rise left when crouched (lower = stronger brace)',
    min: 0.5,
    max: 1,
    step: 0.01,
    decimals: 2,
    novice: 0.95,
    current: 0.88,
    seal6: 0.78,
    get: (): number => STANCE_BRACE.crouch,
    set: (v): void => {
      STANCE_BRACE.crouch = v;
    },
  },
  {
    key: 'braceProne',
    group: 'Stance & Presentation',
    label: 'Prone recoil brace',
    hint: 'Muzzle rise left when prone (lower = stronger bone support)',
    min: 0.35,
    max: 0.95,
    step: 0.01,
    decimals: 2,
    novice: 0.85,
    current: 0.7,
    seal6: 0.52,
    get: (): number => STANCE_BRACE.prone,
    set: (v): void => {
      STANCE_BRACE.prone = v;
    },
  },
  {
    key: 'airborne',
    group: 'Stance & Presentation',
    label: 'Airborne recoil looseness',
    hint: 'Recoil penalty when firing off the ground',
    min: 1,
    max: 2,
    step: 0.05,
    decimals: 2,
    novice: 1.6,
    current: 1.25,
    seal6: 1.1,
    get: (): number => RECOIL.airborne,
    set: (v): void => {
      RECOIL.airborne = v;
    },
  },
  {
    key: 'refAds',
    group: 'Stance & Presentation',
    label: 'ADS speed (M4 ref)',
    hint: 'Bare M4 presentation & sight pickup time',
    min: 0.12,
    max: 0.45,
    step: 0.01,
    unit: ' s',
    decimals: 2,
    novice: 0.34,
    current: 0.22,
    seal6: 0.15,
    get: (): number => HOLD_TUNING.refAds,
    set: (v): void => {
      HOLD_TUNING.refAds = v;
    },
  },
  {
    key: 'adsMotion',
    group: 'Stance & Presentation',
    label: 'ADS moving share',
    hint: 'Share of ADS spent swinging the gun vs hunting for the sight picture',
    min: 0.2,
    max: 0.95,
    step: 0.05,
    decimals: 2,
    novice: 0.45,
    current: 0.6,
    seal6: 0.75,
    get: (): number => HOLD_TUNING.adsMotion,
    set: (v): void => {
      HOLD_TUNING.adsMotion = v;
    },
  },

  // ---- Sway & onset ----
  {
    key: 'hipSway',
    group: 'Sway & Onset',
    label: 'Hip sway multiplier',
    hint: 'Unshouldered sway relative to ADS hold',
    min: 1,
    max: 6,
    step: 0.1,
    unit: '×',
    decimals: 1,
    novice: 4.8,
    current: 3,
    seal6: 1.8,
    get: (): number => SWAY_TUNING.hip,
    set: (v): void => {
      SWAY_TUNING.hip = v;
    },
  },
  {
    key: 'swayStill',
    group: 'Sway & Onset',
    label: 'Standing still sway',
    hint: 'Breath & hold steadiness while still (lower = steadier)',
    min: 0.3,
    max: 1.2,
    step: 0.02,
    decimals: 2,
    novice: 1.05,
    current: 0.82,
    seal6: 0.55,
    get: (): number => SPREAD_MODS.still,
    set: (v): void => {
      SPREAD_MODS.still = v;
    },
  },
  {
    key: 'swayWalking',
    group: 'Sway & Onset',
    label: 'Moving sway',
    hint: 'Sway multiplier while walking',
    min: 0.8,
    max: 2.2,
    step: 0.05,
    decimals: 2,
    novice: 1.65,
    current: 1.15,
    seal6: 0.95,
    get: (): number => SPREAD_MODS.walking,
    set: (v): void => {
      SPREAD_MODS.walking = v;
    },
  },
  {
    key: 'swayCrouch',
    group: 'Sway & Onset',
    label: 'Crouch sway',
    hint: 'Sway steadiness while crouched',
    min: 0.4,
    max: 1,
    step: 0.02,
    decimals: 2,
    novice: 0.92,
    current: 0.78,
    seal6: 0.62,
    get: (): number => SPREAD_MODS.crouch,
    set: (v): void => {
      SPREAD_MODS.crouch = v;
    },
  },
  {
    key: 'swayProne',
    group: 'Sway & Onset',
    label: 'Prone sway',
    hint: 'Sway steadiness while prone',
    min: 0.25,
    max: 0.95,
    step: 0.02,
    decimals: 2,
    novice: 0.82,
    current: 0.6,
    seal6: 0.4,
    get: (): number => SPREAD_MODS.prone,
    set: (v): void => {
      SPREAD_MODS.prone = v;
    },
  },
  {
    key: 'maxRotRate',
    group: 'Sway & Onset',
    label: 'Onset rot speed',
    hint: 'How fast rotational kick drains into the viewmodel',
    min: 1.5,
    max: 8,
    step: 0.1,
    unit: ' rad/s',
    decimals: 1,
    novice: 2.4,
    current: 3.2,
    seal6: 4.5,
    get: (): number => RECOIL.maxRotRate,
    set: (v): void => {
      RECOIL.maxRotRate = v;
    },
  },
  {
    key: 'maxTravelRate',
    group: 'Sway & Onset',
    label: 'Onset push speed',
    hint: 'How fast rearward shove drains into the viewmodel',
    min: 0.1,
    max: 0.6,
    step: 0.01,
    unit: ' m/s',
    decimals: 2,
    novice: 0.16,
    current: 0.22,
    seal6: 0.32,
    get: (): number => RECOIL.maxTravelRate,
    set: (v): void => {
      RECOIL.maxTravelRate = v;
    },
  },
];

function fmt(p: SkillParam, value: number): string {
  return `${value.toFixed(p.decimals)}${p.unit ?? ''}`;
}

function pct(p: SkillParam, value: number): number {
  return Math.max(0, Math.min(100, ((value - p.min) / (p.max - p.min)) * 100));
}

const STYLE_ID = 'ow-skill-debug-style';
const CSS = `
.ow-skill-panel {
  position: fixed;
  top: 12px;
  right: 12px;
  bottom: 12px;
  width: 390px;
  max-width: calc(100vw - 24px);
  z-index: 9000;
  display: flex;
  flex-direction: column;
  background: rgba(12, 15, 20, 0.92);
  color: #e6ecf5;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(8px);
  pointer-events: auto;
  cursor: default;
}
.ow-skill-head {
  padding: 10px 12px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ow-skill-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ow-skill-title {
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  font-size: 11px;
  color: #fff;
}
.ow-skill-live {
  font-size: 11px;
  color: #a9bbd0;
  background: rgba(255, 255, 255, 0.05);
  padding: 5px 7px;
  border-radius: 4px;
}
.ow-skill-presets {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.ow-skill-btn {
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.07);
  color: #eef3fa;
  padding: 4px 8px;
  border-radius: 4px;
  font: inherit;
  font-size: 11px;
}
.ow-skill-btn:hover { background: rgba(255, 255, 255, 0.16); }
.ow-skill-btn.novice { border-color: rgba(245, 145, 86, 0.6); color: #ffb385; }
.ow-skill-btn.current { border-color: rgba(230, 238, 248, 0.5); color: #fff; }
.ow-skill-btn.seal6 { border-color: rgba(94, 234, 212, 0.6); color: #7af5e1; }
.ow-skill-body {
  overflow-y: auto;
  padding: 8px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ow-skill-group {
  font-size: 10px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: #88a0bc;
  margin-top: 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  padding-bottom: 3px;
}
.ow-skill-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ow-skill-row-top {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.ow-skill-label { color: #eef3fa; font-weight: 600; }
.ow-skill-val { color: #ffe08a; font-weight: 700; }
.ow-skill-slider {
  width: 100%;
  margin: 2px 0 0;
  accent-color: #7af5e1;
  cursor: pointer;
}
.ow-skill-ticks {
  position: relative;
  height: 7px;
  margin: 0 7px;
}
.ow-skill-tick {
  position: absolute;
  top: 0;
  width: 2px;
  height: 6px;
  transform: translateX(-50%);
  border-radius: 1px;
}
.ow-skill-tick.novice { background: #f59156; }
.ow-skill-tick.current { background: #e8eef6; }
.ow-skill-tick.seal6 { background: #5eead4; }
.ow-skill-refs {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  font-size: 10px;
}
.ow-skill-chip {
  cursor: pointer;
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  opacity: 0.85;
}
.ow-skill-chip:hover { opacity: 1; text-decoration: underline; }
.ow-skill-chip.novice { color: #ffb385; }
.ow-skill-chip.current { color: #dce5f2; }
.ow-skill-chip.seal6 { color: #7af5e1; }
`;

interface RowControl {
  param: SkillParam;
  input: HTMLInputElement;
  valueEl: HTMLSpanElement;
}

function stopEvent(e: Event): void {
  e.stopPropagation();
}

/** Interactive F9 debug overlay for live shooter-skill tuning (Novice / Current / SEAL Team 6). */
export function installShooterSkillPanel(engine: Engine): () => void {
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  const root = document.createElement('aside');
  root.className = 'ow-skill-panel';
  root.style.display = 'none';
  root.setAttribute('aria-label', 'Shooter Skill Debug');

  const head = document.createElement('div');
  head.className = 'ow-skill-head';
  const titleRow = document.createElement('div');
  titleRow.className = 'ow-skill-title-row';
  const title = document.createElement('span');
  title.className = 'ow-skill-title';
  title.textContent = 'Shooter Skill Tuning (F9)';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ow-skill-btn';
  closeBtn.textContent = 'Resume (F9)';
  titleRow.append(title, closeBtn);

  const liveEl = document.createElement('div');
  liveEl.className = 'ow-skill-live';

  const presets = document.createElement('div');
  presets.className = 'ow-skill-presets';
  const btnNovice = document.createElement('button');
  btnNovice.type = 'button';
  btnNovice.className = 'ow-skill-btn novice';
  btnNovice.textContent = 'Novice (Never Shot)';
  const btnCurrent = document.createElement('button');
  btnCurrent.type = 'button';
  btnCurrent.className = 'ow-skill-btn current';
  btnCurrent.textContent = 'Current Default';
  const btnSeal = document.createElement('button');
  btnSeal.type = 'button';
  btnSeal.className = 'ow-skill-btn seal6';
  btnSeal.textContent = 'SEAL Team 6';
  const btnCopy = document.createElement('button');
  btnCopy.type = 'button';
  btnCopy.className = 'ow-skill-btn';
  btnCopy.textContent = 'Copy JSON';
  presets.append(btnNovice, btnCurrent, btnSeal, btnCopy);
  head.append(titleRow, liveEl, presets);

  const body = document.createElement('div');
  body.className = 'ow-skill-body';
  root.append(head, body);

  const rows: RowControl[] = [];
  const updateLiveReadout = (): void => {
    const def = engine.ctx.peek('weapons')?.current;
    if (!def) {
      liveEl.textContent = 'No active weapon';
      return;
    }
    liveEl.textContent =
      `${def.label} · ADS rise ${(def.recoil.rise / DEG).toFixed(2)}° · ` +
      `Freq ${def.recoil.freq.toFixed(1)} Hz · ADS ${Math.round(def.adsTime * 1000)} ms · ` +
      `Sway ${def.swayScale.toFixed(2)}×`;
  };
  const applyAndSync = (): void => {
    engine.ctx.peek('weapons')?.refreshAllBuilds();
    for (const row of rows) {
      const val = row.param.get();
      row.input.value = String(val);
      row.valueEl.textContent = fmt(row.param, val);
    }
    updateLiveReadout();
  };

  let lastGroup = '';
  for (const param of PARAMS) {
    if (param.group !== lastGroup) {
      lastGroup = param.group;
      const g = document.createElement('div');
      g.className = 'ow-skill-group';
      g.textContent = param.group;
      body.appendChild(g);
    }
    const row = document.createElement('div');
    row.className = 'ow-skill-row';
    row.title = param.hint;

    const top = document.createElement('div');
    top.className = 'ow-skill-row-top';
    const label = document.createElement('span');
    label.className = 'ow-skill-label';
    label.textContent = param.label;
    const valueEl = document.createElement('span');
    valueEl.className = 'ow-skill-val';
    valueEl.textContent = fmt(param, param.get());
    top.append(label, valueEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'ow-skill-slider';
    input.min = String(param.min);
    input.max = String(param.max);
    input.step = String(param.step);
    input.value = String(param.get());
    input.addEventListener('input', (): void => {
      param.set(Number(input.value));
      valueEl.textContent = fmt(param, param.get());
      engine.ctx.peek('weapons')?.refreshAllBuilds();
      updateLiveReadout();
    });

    const ticks = document.createElement('div');
    ticks.className = 'ow-skill-ticks';
    for (const [cls, v] of [
      ['novice', param.novice],
      ['current', param.current],
      ['seal6', param.seal6],
    ] as const) {
      const t = document.createElement('span');
      t.className = `ow-skill-tick ${cls}`;
      t.style.left = `${pct(param, v)}%`;
      ticks.appendChild(t);
    }

    const refs = document.createElement('div');
    refs.className = 'ow-skill-refs';
    for (const [cls, name, v] of [
      ['novice', 'Novice', param.novice],
      ['current', 'Current', param.current],
      ['seal6', 'SEAL6', param.seal6],
    ] as const) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `ow-skill-chip ${cls}`;
      chip.textContent = `${name} ${fmt(param, v)}`;
      chip.addEventListener('click', (): void => {
        param.set(v);
        applyAndSync();
      });
      refs.appendChild(chip);
    }

    row.append(top, input, ticks, refs);
    body.appendChild(row);
    rows.push({ param, input, valueEl });
  }

  const applyPreset = (tier: 'novice' | 'current' | 'seal6'): void => {
    for (const p of PARAMS) p.set(p[tier]);
    applyAndSync();
  };
  btnNovice.addEventListener('click', (): void => applyPreset('novice'));
  btnCurrent.addEventListener('click', (): void => applyPreset('current'));
  btnSeal.addEventListener('click', (): void => applyPreset('seal6'));
  btnCopy.addEventListener('click', (): void => {
    const out: Record<string, number> = {};
    for (const p of PARAMS) out[p.key] = p.get();
    void navigator.clipboard.writeText(JSON.stringify(out, null, 2));
    btnCopy.textContent = 'Copied!';
    setTimeout((): void => {
      btnCopy.textContent = 'Copy JSON';
    }, 1200);
  });

  // Stop clicks/keys inside the panel from firing weapons or triggering game hotkeys.
  root.addEventListener('mousedown', stopEvent);
  root.addEventListener('mouseup', stopEvent);
  root.addEventListener('wheel', stopEvent, { passive: true });

  let open = false;
  const setOpen = (next: boolean): void => {
    if (open === next) return;
    open = next;
    root.style.display = open ? 'flex' : 'none';
    if (open) {
      applyAndSync();
      // Disable game input before releasing pointer lock so lockLost does not open PauseMenu.
      engine.input.enabled = false;
      engine.input.clear();
      engine.input.lockLost = false;
      engine.canvas.style.cursor = 'default';
      if (document.pointerLockElement === engine.canvas) document.exitPointerLock();
    } else {
      engine.canvas.style.cursor = '';
      engine.input.clear();
      engine.input.lockLost = false;
      engine.input.enabled = true;
      engine.input.requestPointerLock();
    }
  };
  closeBtn.addEventListener('click', (): void => setOpen(false));

  // Clicking the game canvas outside the panel resumes shooting right away.
  const onCanvasDown = (): void => {
    if (open) setOpen(false);
  };
  engine.canvas.addEventListener('mousedown', onCanvasDown);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    if (open && e.code === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
      return;
    }
    if (e.code !== 'F9') return;
    // Do not open behind a modal start/pause/market dialog.
    if (!open && document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    setOpen(!open);
  };
  addEventListener('keydown', onKeyDown, true);
  document.body.appendChild(root);

  return (): void => {
    if (open) {
      engine.canvas.style.cursor = '';
      engine.input.enabled = true;
    }
    engine.canvas.removeEventListener('mousedown', onCanvasDown);
    removeEventListener('keydown', onKeyDown, true);
    root.remove();
  };
}

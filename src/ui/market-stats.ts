import { DEG } from '../core/math.ts';
import {
  buildDef,
  type AttachmentConfig,
  type BuiltWeaponDef,
  type OpticId,
} from '../weapons/attachment-rules.ts';
import { shotInterval, type WeaponId } from '../weapons/defs.ts';
import { reactiveFire } from '../weapons/loaders.ts';
import { el, setClass, setText } from './util.ts';

const degrees = (v: number): string => `${v.toFixed(2)}°`;

/** Rows read the same effective definition gameplay fires. `better` is the direction
 * that helps the player; 0 marks a trade-off with no universal direction. `reactive` rows
 * only apply to guns the viewmodel springs on each shot. */
const ROWS: ReadonlyArray<{
  label: string;
  title: string;
  better: -1 | 0 | 1;
  reactive?: true;
  value(def: BuiltWeaponDef): number;
  format(value: number, def: BuiltWeaponDef): string;
}> = [
  {
    label: 'Damage',
    title: 'Per hit before range falloff and armour; shotguns list damage × pellets.',
    better: 1,
    value: (def): number => def.damage,
    format: (v, def): string => (def.pellets ? `${v} × ${def.pellets}` : `${v}`),
  },
  {
    label: 'Fire rate',
    title: 'Rounds per minute; bolt guns use their cycle time.',
    better: 0,
    value: (def): number => 60 / shotInterval(def),
    format: (v): string => `${Math.round(v)} rpm`,
  },
  {
    label: 'Magazine',
    title: 'Rounds per magazine, belt or tube, excluding the chambered round.',
    better: 1,
    value: (def): number => def.magSize,
    format: (v): string => `${v} rds`,
  },
  {
    label: 'Velocity',
    title: 'Muzzle velocity: faster rounds drop less and arrive sooner.',
    better: 1,
    value: (def): number => def.muzzleVelocity,
    format: (v): string => `${v} m/s`,
  },
  {
    label: 'Weight',
    title: 'Loaded weight with attachments: more mass softens recoil but swings slower.',
    better: 0,
    value: (def): number => def.mass,
    format: (v): string => `${v.toFixed(2)} kg`,
  },
  {
    label: 'Balance',
    title: 'Centre of mass ahead of the shoulder: a front-heavy gun sways and swings more.',
    better: 0,
    value: (def): number => def.balance * 100,
    format: (v): string => `${Math.round(v)} cm`,
  },
  {
    label: 'Hip sway',
    title:
      'Hip-fire sway relative to the M4: hip shots follow the barrel, so this scales hip aim error before stance and movement.',
    better: -1,
    value: (def): number => def.swayScale,
    format: (v): string => `${v.toFixed(2)}×`,
  },
  {
    label: 'Swing inertia',
    title:
      'Resistance to turning, relative to the bare gun: a heavier swing lags further behind fast turns and settles slower.',
    better: -1,
    value: (def): number => def.swingInertia,
    format: (v): string => `${v.toFixed(2)}×`,
  },
  {
    label: 'Base ADS spread',
    title: 'Random aimed cone radius before stance, movement and firing modifiers.',
    better: -1,
    value: (def): number => def.spreadAds,
    format: degrees,
  },
  {
    label: 'Vertical recoil',
    title: 'Vertical sightline kick before the shot pattern and stance modifiers.',
    better: -1,
    value: (def): number => def.recoil.pitch / DEG,
    format: degrees,
  },
  {
    label: 'Horizontal recoil',
    title: 'Sideways wander of the shot pattern before stance modifiers.',
    better: -1,
    value: (def): number => def.recoil.yaw / DEG,
    format: degrees,
  },
  {
    label: 'Recoil push',
    title: 'Rearward kick of the gun into the shoulder.',
    better: -1,
    reactive: true,
    value: (def): number => def.recoil.kickBack * 1000,
    format: (v): string => `${v.toFixed(1)} mm`,
  },
  {
    label: 'Recoil recovery',
    title: 'How fast the gun settles back after each shot.',
    better: 1,
    reactive: true,
    value: (def): number => def.recoil.freq,
    format: (v): string => `${v.toFixed(1)} Hz`,
  },
  {
    label: 'ADS time',
    title: 'Time to raise the sights from the hip.',
    better: -1,
    value: (def): number => def.adsTime * 1000,
    format: (v): string => `${Math.round(v)} ms`,
  },
];

/** What each sight shows the eye; a trade-off with no better direction. */
const SIGHTS: Record<OpticId, string> = {
  railway: '4 MOA dot',
  exps3: 'Ring + 1 MOA dot',
  acog: 'Chevron',
  scope: 'Mil crosshair',
};
const sight = (config: AttachmentConfig): string =>
  config.optic === null ? 'Irons' : SIGHTS[config.optic];

interface StatRow {
  tr: HTMLElement;
  owned: HTMLElement;
  draft: HTMLElement;
  pct: HTMLElement;
  word: HTMLElement;
}

/** Owned and draft stats of the selected build; resolved only when a build changes. */
export class MarketStats {
  root: HTMLTableElement;
  caption: HTMLElement;
  ownedHead: HTMLElement;
  rows: StatRow[] = [];
  sight: StatRow;
  _id: WeaponId | null = null;
  _current: AttachmentConfig | null = null;
  _config: AttachmentConfig | null = null;
  _owned = false;

  constructor(parent: HTMLElement) {
    this.root = el('table', 'ow-market-stats', parent);
    this.caption = el('caption', null, this.root);
    const head = el('tr', null, el('thead', null, this.root));
    const column = (label: string): HTMLTableCellElement => {
      const cell = el('th', null, head, label);
      cell.scope = 'col';
      return cell;
    };
    column('Stat');
    this.ownedHead = column('Owned');
    column('Draft');
    column('Change').colSpan = 2;
    const body = el('tbody', null, this.root);
    const row = (label: string, title: string): StatRow => {
      const tr = el('tr', null, body);
      const th = el('th', null, tr, label);
      th.scope = 'row';
      th.title = title;
      const owned = el('td', null, tr);
      const draft = el('td', 'ow-market-stat-draft', tr);
      const pct = el('td', 'ow-market-stat-delta', tr);
      const word = el('td', 'ow-market-stat-delta', tr);
      return { tr, owned, draft, pct, word };
    };
    for (const { label, title } of ROWS) this.rows.push(row(label, title));
    this.sight = row('Sight', 'Reticle seen through the optic, or the iron sights.');
  }

  /** Builds are frozen snapshots, so identity tells whether anything changed. */
  update(id: WeaponId, current: AttachmentConfig, config: AttachmentConfig, owned: boolean): void {
    if (
      id === this._id &&
      current === this._current &&
      config === this._config &&
      owned === this._owned
    )
      return;
    this._id = id;
    this._current = current;
    this._config = config;
    this._owned = owned;
    const stored = buildDef(id, current);
    const draft = buildDef(id, config);
    setText(this.caption, owned ? 'Draft change vs owned build' : 'Draft change vs base weapon');
    this.ownedHead.hidden = !owned;
    this.sight.owned.hidden = !owned;
    const ownedSight = sight(current);
    const draftSight = sight(config);
    setText(this.sight.owned, ownedSight);
    setText(this.sight.draft, draftSight);
    setClass(this.sight.tr, 'changed', draftSight !== ownedSight);
    const reactive = reactiveFire(id);
    for (let i = 0; i < ROWS.length; i++) {
      const row = ROWS[i];
      const cells = this.rows[i];
      cells.tr.hidden = row.reactive === true && !reactive;
      cells.owned.hidden = !owned;
      setText(cells.owned, row.format(row.value(stored), stored));
      const value = row.value(draft);
      setText(cells.draft, row.format(value, draft));
      // An unowned gun stores the base build, so the stored build is always the reference.
      const change = value / row.value(stored) - 1;
      const pct = Math.round(change * 100);
      const quality = pct === 0 ? 0 : Math.sign(change) * row.better;
      setText(cells.pct, pct === 0 ? '' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`);
      setText(cells.word, quality > 0 ? 'better' : quality < 0 ? 'worse' : '');
      setClass(cells.tr, 'changed', pct !== 0);
      setClass(cells.tr, 'better', quality > 0);
      setClass(cells.tr, 'worse', quality < 0);
    }
  }
}

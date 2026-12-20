import { DEG } from '../core/math.ts';
import {
  buildDef,
  type AttachmentConfig,
  type BuiltWeaponDef,
  type OpticId,
} from '../weapons/attachment-rules.ts';
import { RECOIL, shotInterval, type WeaponId } from '../weapons/defs.ts';
import { el, setClass, setText } from './util.ts';

const degrees = (v: number): string => `${v.toFixed(2)}°`;
const times = (v: number): string => `${v.toFixed(2)}×`;

/** Fixed specs of the gun that no attachment changes, so they share one line. */
const SPECS: ReadonlyArray<{ title: string; format(def: BuiltWeaponDef): string }> = [
  {
    title: 'Damage per hit before range falloff and armour; shotguns list damage × pellets.',
    format: (def): string =>
      def.pellets ? `${def.damage} × ${def.pellets} dmg` : `${def.damage} dmg`,
  },
  {
    title: 'Rounds per minute; bolt guns use their cycle time.',
    format: (def): string => `${Math.round(60 / shotInterval(def))} rpm`,
  },
  {
    title: 'Rounds per magazine, belt or tube, excluding the chambered round.',
    format: (def): string => `${def.magSize} rds`,
  },
  {
    title: 'Muzzle velocity: faster rounds drop less and arrive sooner.',
    format: (def): string => `${def.muzzleVelocity} m/s`,
  },
  {
    title: 'Fixed mechanical barrel or choke dispersion cone radius.',
    format: (def): string => `${degrees(def.spreadAds)} spread`,
  },
];

/** Rows read the same effective definition gameplay fires. `better` is the direction
 * that helps the player; 0 marks a trade-off with no universal direction. */
const ROWS: ReadonlyArray<{
  label: string;
  title: string;
  better: -1 | 0 | 1;
  value(def: BuiltWeaponDef): number;
  format(value: number, def: BuiltWeaponDef): string;
}> = [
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
    format: times,
  },
  {
    label: 'Swing inertia',
    title:
      'Resistance to turning, relative to the M4: a heavier swing lags further behind fast turns and settles slower.',
    better: -1,
    value: (def): number => def.swingInertia,
    format: times,
  },
  {
    label: 'Muzzle rise',
    title:
      'How far each aimed shot turns the gun up, from its cartridge, mass, bore height and hand spacing.',
    better: -1,
    value: (def): number => def.recoil.rise / DEG,
    format: degrees,
  },
  {
    label: 'Side wander',
    title: 'How far each aimed shot can swing the muzzle sideways.',
    better: -1,
    value: (def): number =>
      (def.recoil.rise * def.recoil.sideways * (RECOIL.side + RECOIL.bias)) / DEG,
    format: degrees,
  },
  {
    label: 'Recoil energy',
    title: 'Free recoil energy of each shot: the shove of the gun into the shoulder.',
    better: -1,
    value: (def): number => def.recoil.energy,
    format: (v): string => `${v.toFixed(1)} J`,
  },
  {
    label: 'Recoil recovery',
    title: 'How fast the gun settles back after each shot.',
    better: 1,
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
  specs: HTMLElement;
  specCells: HTMLElement[];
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
    this.specs = el('p', 'ow-market-specs', parent);
    this.specCells = SPECS.map(({ title }): HTMLElement => {
      const cell = el('span', null, this.specs);
      cell.title = title;
      return cell;
    });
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
    for (let i = 0; i < SPECS.length; i++) setText(this.specCells[i], SPECS[i].format(draft));
    setText(this.caption, owned ? 'Draft change vs owned build' : 'Draft change vs base weapon');
    this.ownedHead.hidden = !owned;
    this.sight.owned.hidden = !owned;
    const ownedSight = sight(current);
    const draftSight = sight(config);
    setText(this.sight.owned, ownedSight);
    setText(this.sight.draft, draftSight);
    setClass(this.sight.tr, 'changed', draftSight !== ownedSight);
    for (let i = 0; i < ROWS.length; i++) {
      const row = ROWS[i];
      const cells = this.rows[i];
      cells.owned.hidden = !owned;
      setText(cells.owned, row.format(row.value(stored), stored));
      const value = row.value(draft);
      setText(cells.draft, row.format(value, draft));
      // An unowned gun stores the base build, so the stored build is always the reference.
      const baseValue = row.value(stored);
      const change = baseValue > 0 ? value / baseValue - 1 : 0;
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

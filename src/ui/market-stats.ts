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

/** Rows read the same effective definition gameplay fires. `better` is the direction
 * that helps the player; 0 marks a trade-off with no universal direction. */
interface StatDef {
  label: string;
  title: string;
  better: -1 | 0 | 1;
  /** Compared as a percentage; null for a stat that is only text. */
  value: ((def: BuiltWeaponDef) => number) | null;
  format(value: number, def: BuiltWeaponDef, config: AttachmentConfig): string;
}
/** What each sight shows the eye. */
const SIGHTS: Record<OpticId, string> = {
  railway: '4 MOA dot',
  exps3: 'Ring + dot',
  acog: 'Chevron',
  scope: 'Mil cross',
};
const GROUPS: ReadonlyArray<{ label: string; rows: readonly StatDef[] }> = [
  {
    label: 'Firepower',
    rows: [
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
        label: 'Spread',
        title: 'Fixed mechanical barrel or choke dispersion cone radius.',
        better: -1,
        value: (def): number => def.spreadAds,
        format: degrees,
      },
    ],
  },
  {
    label: 'Handling',
    rows: [
      {
        label: 'ADS time',
        title: 'Time to raise the sights from the hip.',
        better: -1,
        value: (def): number => def.adsTime * 1000,
        format: (v): string => `${Math.round(v)} ms`,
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
        label: 'Sight',
        title: 'Reticle seen through the optic, or the iron sights.',
        better: 0,
        value: null,
        format: (_v, _def, { optic }): string => (optic === null ? 'Irons' : SIGHTS[optic]),
      },
    ],
  },
  {
    label: 'Recoil',
    rows: [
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
        label: 'Recovery',
        title: 'How fast the gun settles back after each shot.',
        better: 1,
        value: (def): number => def.recoil.freq,
        format: (v): string => `${v.toFixed(1)} Hz`,
      },
    ],
  },
  {
    label: 'Signature',
    rows: [
      {
        label: 'Heard from',
        title: 'How far soldiers hear the muzzle blast, which gives your position away.',
        better: -1,
        value: (def): number => def.reportRange,
        format: (v): string => `${Math.round(v)} m`,
      },
      {
        label: 'Bullet crack',
        title:
          'A supersonic bullet cracks along its path: soldiers downrange are alerted, but not to where you are. A suppressor cannot quiet it.',
        better: 0,
        value: null,
        format: (_, def): string => (def.crackRange > 0 ? 'Yes' : 'None'),
      },
    ],
  },
];

interface StatRow {
  stat: StatDef;
  tr: HTMLElement;
  owned: HTMLElement;
  draft: HTMLElement;
  pct: HTMLElement;
  word: HTMLElement;
}

function statRow(body: HTMLElement, stat: StatDef): StatRow {
  const tr = el('tr', stat.value ? null : 'ow-market-stat-text', body);
  const th = el('th', null, tr, stat.label);
  th.scope = 'row';
  th.title = stat.title;
  const owned = el('td', 'ow-market-stat-owned', tr);
  const draft = el('td', 'ow-market-stat-draft', tr);
  const pct = el('td', 'ow-market-stat-delta', tr);
  const word = el('td', 'ow-market-stat-delta', tr);
  return { stat, tr, owned, draft, pct, word };
}

/** Owned and draft stats of the selected build; resolved only when a build changes. */
export class MarketStats {
  root: HTMLTableElement;
  caption: HTMLElement;
  ownedHead: HTMLElement;
  rows: StatRow[] = [];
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
    for (const { label, rows } of GROUPS) {
      const body = el('tbody', null, this.root);
      const group = el('th', null, el('tr', 'ow-market-stat-group', body), label);
      group.scope = 'rowgroup';
      group.colSpan = 5;
      for (const stat of rows) this.rows.push(statRow(body, stat));
    }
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
    setText(this.ownedHead, owned ? 'Owned' : 'Base');
    for (const { stat, ...cells } of this.rows) {
      // An unowned gun stores the base build, so the stored build is always the reference.
      const baseValue = stat.value?.(stored) ?? 0;
      const value = stat.value?.(draft) ?? 0;
      const baseText = stat.format(baseValue, stored, current);
      const text = stat.format(value, draft, config);
      setText(cells.owned, baseText);
      setText(cells.draft, text);
      const change = baseValue > 0 ? value / baseValue - 1 : 0;
      const pct = Math.round(change * 100);
      const quality = pct === 0 ? 0 : Math.sign(change) * stat.better;
      setText(cells.pct, pct === 0 ? '' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`);
      setText(cells.word, quality > 0 ? 'better' : quality < 0 ? 'worse' : '');
      setClass(cells.tr, 'changed', stat.value ? pct !== 0 : text !== baseText);
      setClass(cells.tr, 'better', quality > 0);
      setClass(cells.tr, 'worse', quality < 0);
    }
  }
}

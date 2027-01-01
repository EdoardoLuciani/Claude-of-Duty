/** Market credits and shop sessions.
 * Score deltas fund credits 1:1; intel credits are independent. Purchases do not alter score.
 * The session mode sets starting credits. A Survival run starts empty-handed in a shop session
 * before its first wave, and never leaves it without a gun. A wave clear starts the looting
 * grace period, then opens another; the market overlay owns the gameplay pause.
 * HUD snapshots are pooled; copy rather than retain them.
 */

import type { EngineContext, SystemId } from '../core/context.ts';
import { SESSION_MODE_POLICY } from '../core/playable-maps.ts';
import type { Health } from '../player/health.ts';
import type { PlayerSystem } from '../player/index.ts';
import { HEALING, HEALTH } from '../player/tuning.ts';
import {
  type AttachmentConfig,
  BASE_ATTACHMENTS,
  isAttachmentConfig,
  SLOTS,
} from '../weapons/attachment-rules.ts';
import { WEAPON_DEFS, type WeaponId } from '../weapons/defs.ts';
import { GRENADES_MAX } from '../weapons/grenade-hand.ts';
import type { WeaponSystem } from '../weapons/index.ts';
import { STRIKES_MAX } from '../weapons/strike-radio.ts';
import { ATTACHMENT_CATALOG, ATTACHMENT_OFFERS } from './attachments.ts';

export type MarketItemId = WeaponId | 'ammo' | 'grenade' | 'armour' | 'bandage' | 'strike';
type MarketSlot = 'kit' | 'secondary' | 'primary' | 'strike';
type MarketAction = 'buy' | 'equipped' | 'max';
interface HudItem {
  id: MarketItemId;
  label: string;
  cost: number;
  max: number;
  step: number;
  unit: string;
  blurb: string;
  slot: MarketSlot;
  level: number;
  affordable: boolean;
  action: MarketAction;
}
interface HudBuild {
  id: WeaponId;
  /** The unconfirmed draft; `current` is the gun's stored build (base when unowned). */
  config: AttachmentConfig;
  current: AttachmentConfig;
  owned: boolean;
  total: number;
  affordable: boolean;
  available: boolean;
  changed: boolean;
  canConfirm: boolean;
}
interface HudState {
  items: HudItem[];
  /** Credits that supplies may not use: the price of a gun for an unarmed player. */
  reserve: number;
  build: HudBuild | null;
  attachments: Array<
    (typeof ATTACHMENT_CATALOG)[number] & { compatible: boolean; available: boolean }
  >;
}

/** Looting time after a wave clear, before the shop pauses the wave countdown. */
export const MARKET_DELAY = 15;
/** Seconds of play before the shop that precedes the first wave: just enough to draw the scene. */
const OPENING_MARKET_DELAY = 0.1;
/** Bought for a player who leaves the shop without a gun. */
export const FALLBACK_GUN = 'pistol';
const FALLBACK_COST = 350;

/** Price of filling an empty reserve. A refill charges only for the missing share. */
const FULL_AMMO_COST = 300;
/** `level` is the percentage still carried; rounds up to ten credits. */
const ammoCost = (level: number): number => Math.ceil((FULL_AMMO_COST * (100 - level)) / 1000) * 10;

/** Catalog order is the shop layout. Kits/strikes BUY (MAX at cap);
 *  guns are bought as builds (`beginBuild`/`confirmBuild`), EQUIPPED when owned. */
const CATALOG = [
  {
    id: 'ammo',
    label: 'Ammo Refill',
    cost: FULL_AMMO_COST,
    step: 100,
    max: 100,
    unit: 'pct',
    slot: 'kit',
    blurb: 'Refill all spares',
  },
  {
    id: 'grenade',
    label: 'Grenade Pack',
    cost: 200,
    step: 1,
    max: GRENADES_MAX,
    slot: 'kit',
    blurb: 'Frag · +1',
  },
  {
    id: 'armour',
    label: 'Armour Plate',
    cost: 150,
    step: HEALTH.plateSize,
    max: HEALTH.maxArmour,
    slot: 'kit',
    blurb: 'Ceramic · 25% then buffer',
  },
  {
    id: 'bandage',
    label: 'Bandage',
    cost: 100,
    step: 1,
    max: HEALING.maxCount,
    slot: 'kit',
    blurb: 'Dressing · hold H · +50 HP',
  },
  {
    id: FALLBACK_GUN,
    cost: FALLBACK_COST,
    step: 1,
    max: 1,
    blurb: 'Semi-auto · 9×19',
  },
  { id: 'smg', cost: 850, step: 1, max: 1, blurb: 'SMG · 9×19' },
  {
    id: 'shotgun',
    cost: 550,
    step: 1,
    max: 1,
    blurb: 'Pump · 12g',
  },
  {
    id: 'rifle',
    cost: 1150,
    step: 1,
    max: 1,
    blurb: 'Carbine · 5.56',
  },
  {
    id: 'mcx',
    cost: 650,
    step: 1,
    max: 1,
    blurb: 'Carbine · .300 BLK',
  },
  {
    id: 'lmg',
    cost: 2400,
    step: 1,
    max: 1,
    blurb: 'LMG · 7.62',
  },
  {
    id: 'sniper',
    cost: 1550,
    step: 1,
    max: 1,
    blurb: 'Bolt · 8.6',
  },
  {
    id: 'strike',
    label: 'Missile Strike',
    cost: 600,
    step: 1,
    max: STRIKES_MAX,
    slot: 'strike',
    blurb: 'AGM-114R · radio laser',
  },
] as const;

export class MarketSystem {
  static readonly id = 'market';
  static readonly deps: SystemId[] = ['weapons', 'player'];
  declare ctx: EngineContext;
  declare weapons: WeaponSystem;
  declare player: PlayerSystem;
  declare health: Health;
  declare credits: number;
  open: boolean = false;
  /** When the shop should open (ctx.time.elapsed), 0 when not pending. */
  declare _marketAt: number;
  declare _pendingWave: number;
  _pending: { id: WeaponId; config: AttachmentConfig } | null = null;
  _buildHud: HudBuild = {
    id: 'rifle',
    config: BASE_ATTACHMENTS,
    current: BASE_ATTACHMENTS,
    owned: false,
    total: 0,
    affordable: false,
    available: false,
    changed: false,
    canConfirm: false,
  };
  // Preallocated shop snapshot.
  _hud: HudState = {
    build: null,
    reserve: 0,
    attachments: ATTACHMENT_CATALOG.map((entry): HudState['attachments'][number] => ({
      ...entry,
      compatible: false,
      available: false,
    })),
    items: CATALOG.map((c): HudItem => ({
      id: c.id,
      label: 'label' in c ? c.label : WEAPON_DEFS[c.id].label,
      cost: c.cost,
      max: c.max,
      step: c.step,
      unit: 'unit' in c ? c.unit : '',
      blurb: c.blurb,
      slot: 'slot' in c ? c.slot : WEAPON_DEFS[c.id].slot,
      level: 0,
      affordable: false,
      action: 'buy',
    })),
  };

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.weapons = ctx.get('weapons');
    this.player = ctx.get('player');
    this.health = this.player.health;
    this.reset();

    // Credits mirror the score's rewards 1:1 (kills, headshots, wave bonuses);
    // spending is the only divergence.
    ctx.events.on('score:change', (e): void => {
      this.credits += Math.max(0, e.delta);
    });

    ctx.events.on('wave:complete', (e): void => {
      // Arm the grace period; the shop opens from update() once it elapses.
      this._pendingWave = e.wave;
      this._marketAt = this.ctx.time.elapsed + MARKET_DELAY;
    });

    ctx.events.on('game:restart', (): void => this.reset());
  }

  get armed(): boolean {
    return this.weapons.owned.size > 0;
  }

  _level(itemId: MarketItemId): number {
    if (itemId === 'grenade') return this.weapons.grenade.count;
    if (itemId === 'armour') return this.health.armour;
    if (itemId === 'bandage') return this.player.bandages;
    if (itemId === 'ammo') return Math.floor(this.weapons.ammoFraction() * 100);
    if (itemId === 'strike') return this.weapons.radio.strikes;
    return this.weapons.owns(itemId) ? 1 : 0;
  }

  /** Engine update hook: open the shop once the grace period elapses. */
  update(): void {
    if (this._marketAt <= 0 || this.open) return;
    // The field is quiet after a clear, but a stray blast can still kill the
    // player mid-window — never open the shop over the death screen.
    if (this.player.dead) return;
    if (this.ctx.time.elapsed >= this._marketAt) {
      this.openShop(this._pendingWave);
      this._marketAt = 0;
    }
  }

  /** Open a shop session; `wave` is the wave just cleared, 0 at a counter. */
  openShop(wave = 0): void {
    if (this.open) return;
    this.open = true;
    this.ctx.events.emit('market:open', { wave });
  }

  /** End the session. The wave countdown continues where the pause froze it. */
  closeShop(): void {
    if (!this.open) return;
    if (!this.armed && this.beginBuild(FALLBACK_GUN)) this.confirmBuild();
    this.cancelBuild();
    this.open = false;
    this.ctx.events.emit('market:close', {});
  }

  /** Buy one supply unit when the shop is open and affordable; weapons are bought as builds. */
  buy(itemId: Exclude<MarketItemId, WeaponId>): boolean {
    if (!this.open) return false;
    const item = this.getHudState().items.find((it): boolean => it.id === itemId);
    if (!item?.affordable) return false;
    if (itemId === 'grenade') this.weapons.grenade.add(item.step);
    else if (itemId === 'armour') this.health.addArmour(item.step);
    else if (itemId === 'bandage') this.player.addBandages(item.step);
    else if (itemId === 'ammo') this.weapons.refillAmmo();
    else this.weapons.radio.addStrikes(item.step);
    this.charge(itemId, item.cost);
    return true;
  }

  private charge(item: MarketItemId, cost: number, config: AttachmentConfig | null = null): void {
    this.credits -= cost;
    this.ctx.events.emit('market:purchase', { item, cost, credits: this.credits, config });
  }

  /** One draft, never an inventory: changing selection discards the previous draft. */
  beginBuild(id: WeaponId): boolean {
    if (!this.open) return false;
    // Unowned guns hold the base build, so this is always the starting point.
    this._pending = { id, config: this.weapons.getAttachments(id) };
    return true;
  }

  setBuild(config: unknown): boolean {
    if (!this.open || !this._pending || !isAttachmentConfig(config, this._pending.id)) return false;
    this._pending.config = Object.freeze({
      optic: config.optic,
      muzzle: config.muzzle,
      rail: config.rail,
      foregrip: config.foregrip,
    });
    return true;
  }

  cancelBuild(): void {
    this._pending = null;
    this._hud.build = null;
  }

  confirmBuild(): boolean {
    const build = this.getHudState().build;
    if (!build?.canConfirm || !this.weapons.applyBuild(build.id, build.config)) return false;
    this.charge(build.id, build.total, build.config);
    this.beginBuild(build.id);
    return true;
  }

  _updateBuild(): void {
    const pending = this._pending;
    this._hud.build = pending ? this._buildHud : null;
    if (!pending) return;
    const { id, config } = pending;
    const h = this._buildHud;
    h.id = id;
    h.config = config;
    h.owned = this.weapons.owns(id);
    const current = (h.current = this.weapons.getAttachments(id));
    h.total = 0;
    if (!h.owned) for (const item of CATALOG) if (item.id === id) h.total = item.cost;
    h.changed = !h.owned;
    for (const slot of SLOTS) {
      const selected = config[slot];
      const changed = selected !== current[slot];
      // New attachments are charged; replaced or removed ones are discarded without refund.
      h.changed ||= changed;
      if (changed && selected) h.total += ATTACHMENT_OFFERS[selected].cost;
    }
    h.available = this.weapons.canConfigure(id, config);
    h.affordable = this.credits >= h.total;
    h.canConfirm = this.open && h.changed && h.available && h.affordable;
    for (const offer of this._hud.attachments) {
      // Allocates only while a draft is open, when the shop has paused the game.
      const candidate: unknown = { ...config, [offer.slot]: offer.id };
      offer.compatible = isAttachmentConfig(candidate, id);
      offer.available =
        isAttachmentConfig(candidate, id) && this.weapons.canConfigure(id, candidate);
    }
  }

  /** Write the market's part of the HUD state. Polled by `ui` every lateUpdate. */
  fillHud(h: { credits: number; marketIn: number }): void {
    h.credits = this.credits;
    h.marketIn =
      this._marketAt > 0 && !this.open
        ? Math.max(0, Math.ceil(this._marketAt - this.ctx.time.elapsed))
        : 0;
  }

  /** Stable snapshot polled by the shop overlay. */
  getHudState(): HudState {
    const h = this._hud;
    h.reserve = this.armed ? 0 : FALLBACK_COST;
    for (const it of h.items) {
      const lvl = this._level(it.id);
      it.level = lvl;
      if (it.id === 'ammo') it.cost = ammoCost(lvl);
      const gun = it.slot === 'primary' || it.slot === 'secondary';
      it.affordable = lvl < it.max && this.credits - (gun ? 0 : h.reserve) >= it.cost;
      it.action = lvl < it.max ? 'buy' : gun ? 'equipped' : 'max';
    }
    this._updateBuild();
    return h;
  }

  /** Cache payout. Separate from score:change so the record and the shop can diverge. */
  addCredits(n: number): void {
    this.credits += n;
  }

  reset(): void {
    this.closeShop();
    const { config, time } = this.ctx;
    const { startingCredits, survivalSystems } = SESSION_MODE_POLICY[config.mode];
    this.credits = startingCredits;
    this._pendingWave = this._marketAt = 0;
    if (survivalSystems && !config.deterministic) {
      this._marketAt = time.elapsed + OPENING_MARKET_DELAY;
      this.weapons.disarm();
      this.health.armour = this.player.healCtrl.bandages = 0;
    }
  }
}

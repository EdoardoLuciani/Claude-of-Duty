import type { EngineContext } from '../core/context.ts';
import { damp } from '../core/math.ts';
import type { MarketSystem } from '../market/index.ts';
import { SLOTS } from '../weapons/attachment-rules.ts';
import { isWeaponId } from '../weapons/defs.ts';
import { marketIcon } from './market-icons.ts';
import { MarketInspection } from './market-inspection.ts';
import { MarketStats } from './market-stats.ts';
import { MouseCapture } from './mouse-capture.ts';
import { el, setText, setStyle, setClass } from './util.ts';

type MarketItem = ReturnType<MarketSystem['getHudState']>['items'][number];
type MarketOffer = ReturnType<MarketSystem['getHudState']>['attachments'][number];
type MarketSlot = MarketItem['slot'];
interface BuildChoice {
  input: HTMLInputElement;
  chip: HTMLElement;
  price: HTMLElement;
  cost: string;
}
interface BuildControl {
  slot: (typeof SLOTS)[number];
  row: HTMLElement;
  none: BuildChoice;
  // Pooled HUD offers: read in place every frame, never looked up.
  options: Array<BuildChoice & { offer: MarketOffer }>;
}
interface MarketCard {
  card: HTMLElement;
  price: string;
  /** Units carried, or a weapon's price. */
  count: HTMLElement;
  /** Null for a weapon, which is bought as a build. */
  supply: {
    btn: HTMLButtonElement;
    verb: HTMLElement;
    pips: HTMLElement[];
    fill: HTMLElement | null;
  } | null;
}
const SECTION: Record<MarketSlot, string> = {
  kit: 'Resupply',
  secondary: 'Secondary',
  primary: 'Primary',
  strike: 'Ordnance',
};
const NUMBER = new Intl.NumberFormat('en-US');
/** A supply's stock out of its cap. */
function stockText(item: MarketItem, level = item.level): string {
  return item.unit === 'pct'
    ? `${level}%`
    : `${Math.floor(level / item.step)}/${Math.floor(item.max / item.step)}`;
}
/** Training's unlimited credits format as ∞. */
function creditsText(credits: number): string {
  return NUMBER.format(Math.max(0, Math.round(credits)));
}
function targetCard(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest('[data-item]') : null;
}

/** The market overlay for wave breaks and range counters. Opening it suspends gameplay;
 * gameplay resumes only after mouse capture returns. It animates on raw wall time. */
export class MarketOverlay {
  readonly market: MarketSystem;
  readonly root: HTMLDialogElement;
  private readonly body: HTMLElement;
  private readonly leave: HTMLElement;
  private readonly leaveButton: HTMLButtonElement;
  private readonly fallbackLeave: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly capture: MouseCapture;
  private disposed = false;
  private readonly waveLabel: HTMLElement;
  private readonly creditsLabel: HTMLElement;
  private readonly creditsAfter: HTMLElement;
  _onClick: (event: MouseEvent) => void;
  _onOver: (event: MouseEvent) => void;
  _onKey: (event: KeyboardEvent) => void;
  _onFocus: (event: FocusEvent) => void;
  inspection: MarketInspection;
  /** Attachment choices under the gun; shown while a build is open. */
  parts: HTMLElement;
  buildControls: BuildControl[] = [];
  stats: MarketStats;
  /** Stands in for the stats while a supply is selected. */
  stock: { root: HTMLElement; carried: HTMLElement; after: HTMLElement };
  total: HTMLElement;
  reset: HTMLButtonElement;
  buildStatus: HTMLElement;
  confirm: HTMLButtonElement;
  cards: MarketCard[] = [];
  active: boolean = false;
  shown: number = 0;
  wave: number = 0;
  _pulse: number = 0;
  _hoverId: string | null = null;
  _focusId: string | null = null;

  constructor(
    parent: HTMLElement,
    private readonly ctx: EngineContext
  ) {
    this.market = ctx.get('market');

    this.root = el('dialog', 'ow-market ow-dialog', parent);
    this.root.setAttribute('aria-labelledby', 'ow-market-title');
    this.root.oncancel = (event): void => {
      event.preventDefault(); // Keep the modal until mouse capture succeeds.
      this.skip();
    };
    // Without fresh user activation, browsers ignore preventDefault and close anyway.
    this.root.onclose = (): void => {
      if (!this.active || this.root.open) return;
      this.root.showModal();
      if (!this.body.inert) this.skip();
    };
    this.capture = new MouseCapture(ctx.engine, this.resumeGameplay, (): void => {
      this.setStatus('Mouse capture unavailable. Retry or continue without pointer lock.');
      this.fallbackLeave.hidden = false;
    });
    const panel = el('div', 'ow-market-panel', this.root);

    const head = el('div', 'ow-market-head', panel);
    const heading = el('div', null, head);
    const title = el('div', 'ow-market-title', heading, 'Supply market');
    title.id = 'ow-market-title';
    // Start focus on the title, not the first card: focusing a supply shows its pending spend.
    title.tabIndex = -1;
    title.autofocus = true;
    this.waveLabel = el('div', 'ow-market-wave', heading);
    this.status = el('div', 'ow-market-hint', head);
    this.status.setAttribute('role', 'status');
    const cred = el('div', 'ow-market-cred', head);
    this.creditsLabel = el('b', null, cred, '');
    this.creditsAfter = el('span', 'ow-market-cred-after', cred);
    el('i', null, cred, 'credits');
    if (ctx.get('world').queries.rangeTargets.length) {
      const clear = el('button', 'ow-market-skip', head, 'Clear impact marks');
      clear.type = 'button';
      clear.onclick = (): void =>
        this.run('clearImpactMarks', (): void => {
          this.ctx.get('fx').clearDecals();
          this.setStatus('Impact marks cleared.');
        });
    }
    const leave = el('button', 'ow-market-skip', head);
    leave.type = 'button';
    leave.onclick = (): void => this.skip();
    this.leave = el('span', null, leave, 'Resume');
    el('kbd', null, leave, 'Esc');
    this.leaveButton = leave;
    this.fallbackLeave = el('button', 'ow-market-skip', head, 'Continue without lock');
    this.fallbackLeave.type = 'button';
    this.fallbackLeave.hidden = true;
    this.fallbackLeave.onclick = (): void =>
      this.run('resumeFallback', (): void => this.capture.enterFallback());

    this.body = el('div', 'ow-market-body', panel);
    const catalog = el('div', 'ow-market-catalog', this.body);
    this.inspection = new MarketInspection(this.body, ctx.get('weapons'));
    this.parts = el('div', 'ow-market-parts', this.inspection.root);
    const buildPanel = el('section', 'ow-market-build', this.body);
    buildPanel.setAttribute('aria-label', 'Details and price');
    for (const slot of SLOTS) {
      const name = slot === 'foregrip' ? 'Grip' : slot[0].toUpperCase() + slot.slice(1);
      const row = el('div', 'ow-market-build-slot', this.parts);
      row.setAttribute('role', 'radiogroup');
      row.setAttribute('aria-label', `${name} attachment`);
      el('h3', 'ow-market-sec-l', row, name);
      // Native radios keep arrow-key selection and form semantics; CSS styles the chips.
      const choice = (value: string, label: string, price: string): BuildChoice => {
        const chip = el('label', 'ow-market-chip', row);
        const input = el('input', null, chip);
        input.type = 'radio';
        input.name = `ow-market-${slot}`;
        input.dataset.slot = slot;
        input.value = value;
        el('span', null, chip, label);
        return { input, chip, price: el('b', null, chip, price), cost: price };
      };
      const none = choice('', slot === 'optic' ? 'Iron sights' : 'None', 'free');
      const options: BuildControl['options'] = [];
      for (const offer of this.market.getHudState().attachments)
        if (offer.slot === slot)
          options.push({ offer, ...choice(offer.id, offer.label, NUMBER.format(offer.cost)) });
      this.buildControls.push({ slot, row, none, options });
    }
    this.parts.onchange = (e): void =>
      this.edit('selectAttachment', (): void => {
        const input = e.target;
        const build = this.market.getHudState().build;
        if (!build || !(input instanceof HTMLInputElement)) return;
        const slot = input.dataset.slot;
        if (slot && this.market.setBuild({ ...build.config, [slot]: input.value || null }))
          this._preview(build.id);
        this._updateBuild();
      });
    // Only the stats scroll; the price and actions below them stay visible.
    const details = el('div', 'ow-market-build-stats', buildPanel);
    this.stats = new MarketStats(details);
    const stock = el('dl', 'ow-market-details', details);
    el('dt', null, stock, 'Carried');
    const carried = el('dd', null, stock);
    el('dt', null, stock, 'After buying');
    this.stock = { root: stock, carried, after: el('dd', null, stock) };
    const pay = el('div', 'ow-market-build-pay', buildPanel);
    const total = el('div', 'ow-market-build-total', pay);
    el('span', null, total, 'Total');
    this.total = el('b', null, total, '0');
    const actions = el('div', 'ow-market-build-actions', pay);
    this.buildStatus = el('p', null, pay);
    this.buildStatus.setAttribute('role', 'status');
    this.confirm = el('button', 'ow-market-confirm', actions, 'Buy build');
    this.confirm.type = 'button';
    this.confirm.onclick = (): void =>
      this.edit('confirmBuild', (): void => {
        const id = this.inspection.activeId;
        if (id) this._buy(id);
      });
    this.reset = el('button', 'ow-market-build-reset', actions, 'Reset');
    this.reset.type = 'button';
    this.reset.onclick = (): void =>
      this.edit('resetBuild', (): void => {
        const id = this.market.getHudState().build?.id;
        if (id) this._select(id);
      });
    const items = this.market.getHudState().items;
    let lastSlot: MarketSlot | '' = '';
    for (const item of items) {
      if (item.slot !== lastSlot) {
        lastSlot = item.slot;
        el('h3', 'ow-market-sec-l', catalog, SECTION[item.slot]);
      }
      catalog.appendChild(this._card(item));
    }

    this._onClick = (e: MouseEvent): void =>
      this.edit('selectItem', (): void => {
        const id = targetCard(e.target)?.dataset.item;
        const item = this.market.getHudState().items.find((it): boolean => it.id === id);
        if (!item) return;
        // Buying a supply leaves the open build alone.
        if (
          !isWeaponId(item.id) &&
          e.target instanceof Element &&
          e.target.closest('.ow-market-buy')
        )
          this._buy(item.id);
        else if (item.id !== this.inspection.activeId) this._select(item.id);
      });
    this._onOver = (e: MouseEvent): void => {
      if (!this.active) return;
      const id = targetCard(e.target)?.dataset.item ?? null;
      if (id === this._hoverId) return;
      this._hoverId = id;
      if (id) this.ctx.peek('ui')?.sfx('market_hover', 0.4);
    };
    this._onFocus = (e): void => {
      if (!this.active) return;
      // A mouse click focuses too, but its pending spend ends with the hover.
      const keyboard = e.target instanceof Element && e.target.matches(':focus-visible');
      this._focusId = keyboard ? (targetCard(e.target)?.dataset.item ?? null) : null;
    };
    this._onKey = (e: KeyboardEvent): void => {
      if (!this.active) return;
      if (
        (e.code === 'Enter' || e.code === 'Space') &&
        e.target instanceof HTMLElement &&
        e.target.matches('.ow-market-card[data-item]')
      ) {
        e.preventDefault();
        e.target.click();
      }
    };
    this.root.addEventListener('click', this._onClick);
    this.root.addEventListener('mouseover', this._onOver);
    this.root.addEventListener('focusin', this._onFocus);
    addEventListener('keydown', this._onKey);

    setStyle(this.root, 'display', 'none');
  }

  _card(item: MarketItem): HTMLElement {
    const card = el('div', 'ow-market-card', null);
    card.dataset.item = item.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `${item.label}, select to inspect`);
    marketIcon(item.id, el('div', 'ow-market-icon', card));
    const text = el('div', null, card);
    el('div', 'ow-market-name', text, item.label);
    const price = NUMBER.format(item.cost);
    if (isWeaponId(item.id)) {
      el('div', 'ow-market-stock', text, item.blurb);
      const count = el('div', 'ow-market-cost', card);
      this.cards.push({ card, price, count, supply: null });
      return card;
    }
    const stock = el('div', 'ow-market-stock', text);
    const pips: HTMLElement[] = [];
    let fill: HTMLElement | null = null;
    if (item.unit === 'pct') fill = el('i', null, el('div', 'ow-market-bar', stock));
    else {
      const row = el('div', 'ow-market-pips', stock);
      for (let i = 0; i < Math.floor(item.max / item.step); i++) pips.push(el('i', null, row));
    }
    const count = el('span', null, stock);
    const btn = el('button', 'ow-market-buy', card);
    btn.type = 'button';
    btn.setAttribute('aria-label', `Purchase ${item.label} for ${item.cost} credits`);
    el('b', null, btn, price);
    const verb = el('span', null, btn, 'Buy');
    this.cards.push({ card, price, count, supply: { btn, verb, pips, fill } });
    return card;
  }

  show(wave = 0): void {
    if (this.active || this.disposed) return;
    const { engine, input } = this.ctx;
    this.active = true;
    this.shown = 0;
    this.wave = wave;
    this._hoverId = this._focusId = null;
    this.inspection.active = true;
    this.inspection.controls.enabled = false;
    setStyle(this.root, 'display', ''); // Initial focus needs a rendered dialog.
    this.root.showModal();
    this._select(this.ctx.get('weapons').activeId); // Open on the gun in hand.
    // Hold the weapon pose, reloads, live grenades and the wave clock while shopping.
    engine.setGameplaySuspended(true);
    input.enabled = false;
    input.clear();
    if (this.capture.locked) document.exitPointerLock();
  }

  hide(): void {
    this.capture.cancel();
    this.active = false;
    this.root.close();
    this.shown = 0;
    setStyle(this.root, 'display', 'none'); // Terminal errors stop the UI update hook too.
    this.body.inert = false;
    setText(this.leave, 'Resume');
    this.fallbackLeave.hidden = true;
    this.setStatus('');
    this._hoverId = this._focusId = null;
    this.inspection.hide();
  }

  /** Inspect an item; a weapon also opens a fresh build of it, dropping any other draft. */
  _select(id: MarketItem['id']): void {
    if (isWeaponId(id)) this.market.beginBuild(id);
    else this.market.cancelBuild();
    this._preview(id);
    this._updateBuild();
  }

  _preview(id: string): void {
    const state = this.market.getHudState();
    const item = state.items.find((it): boolean => it.id === id);
    if (!item) return;
    for (const row of this.cards) setClass(row.card, 'inspecting', row.card.dataset.item === id);
    const config = state.build?.id === item.id ? state.build.config : undefined;
    setText(this.inspection.blurb, item.blurb);
    void this.inspection.select(item.id, item.label, config);
  }

  _updateBuild(state = this.market.getHudState()): void {
    const build = state.build;
    this.parts.hidden = this.stats.root.hidden = this.reset.hidden = !build;
    this.stock.root.hidden = !!build;
    if (!build) {
      const supply = state.items.find((it): boolean => it.id === this.inspection.activeId);
      if (supply) this._updateSupply(supply);
      return;
    }
    this.stats.update(build.id, build.current, build.config, build.owned);
    for (const control of this.buildControls) {
      const value = build.config[control.slot] ?? '';
      const fitted = build.current[control.slot];
      const { input: none, price: nonePrice, cost: noneCost } = control.none;
      if (none.checked !== !value) none.checked = !value;
      setText(nonePrice, fitted ? noneCost : 'fitted');
      let compatible = false;
      for (const { offer, input, chip, price, cost } of control.options) {
        compatible ||= offer.compatible;
        if (chip.hidden !== !offer.compatible) chip.hidden = !offer.compatible;
        if (input.disabled !== !offer.available) input.disabled = !offer.available;
        if (input.checked !== (offer.id === value)) input.checked = offer.id === value;
        setText(price, offer.id === fitted ? 'fitted' : cost);
      }
      // Slots this weapon cannot mount stay out of the way.
      if (control.row.hidden !== !compatible) control.row.hidden = !compatible;
    }
    setText(this.total, NUMBER.format(build.total));
    setText(this.confirm, build.owned ? 'Apply changes' : 'Buy build');
    this.confirm.disabled = this.body.inert || !build.canConfirm;
    setText(
      this.buildStatus,
      !build.available
        ? 'This build is unavailable: weapon or attachment failed to load.'
        : !build.affordable
          ? 'Not enough credits for this build.'
          : !build.changed
            ? 'No changes to apply.'
            : 'Nothing is spent until you confirm.'
    );
  }

  _updateSupply(item: MarketItem): void {
    const full = item.action === 'max';
    setText(this.stock.carried, stockText(item));
    setText(this.stock.after, stockText(item, Math.min(item.max, item.level + item.step)));
    setText(this.total, NUMBER.format(item.cost));
    setText(this.confirm, full ? 'Full' : 'Buy');
    this.confirm.disabled = this.body.inert || !item.affordable;
    setText(
      this.buildStatus,
      full
        ? 'You cannot carry more.'
        : item.affordable
          ? 'Bought immediately.'
          : 'Not enough credits.'
    );
  }

  skip(): void {
    this.run('resume', (): void => this.requestResume());
  }

  private setStatus(message: string): void {
    setText(this.status, message);
  }

  private run(action: string, call: () => void): void {
    if (!this.active || this.ctx.engine.error) return;
    try {
      call();
    } catch (error) {
      this.ctx.engine.fail('ui', action, error);
    }
  }

  /** Catalog and build edits are ignored while a resume is pending. */
  private edit(action: string, call: () => void): void {
    this.run(action, (): void => {
      if (!this.body.inert) call();
    });
  }

  private requestResume(): void {
    this.body.inert = this.confirm.disabled = true;
    setText(this.leave, 'Retry resume');
    this.leaveButton.focus();
    this.setStatus('Waiting for mouse capture. Retry if needed.');
    this.capture.request();
  }

  private resumeGameplay = (): void => {
    const { engine, input } = this.ctx;
    this.run('resume', (): void => {
      this.hide();
      this.market.closeShop();
      engine.setGameplaySuspended(false); // Clears pending inputs and pointer-lock loss.
      input.enabled = true;
    });
  };

  /** Buy one unit of a supply, or confirm the open build of a weapon. */
  _buy(id: MarketItem['id']): void {
    const weapon = isWeaponId(id);
    if (!(weapon ? this.market.confirmBuild() : this.market.buy(id))) {
      if (weapon) this.setStatus('This build could not be equipped.');
      this.ctx.peek('ui')?.sfx('market_deny', 0.75);
      return;
    }
    this._pulse = 1;
    this.ctx.peek('ui')?.sfx('market_buy', 0.9);
  }

  /** Driven from ui.lateUpdate with RAW dt — the sim clock is frozen here. */
  update(rawDt: number): void {
    // hide() closes the dialog at once; only opening fades in.
    if (!this.active) return;
    this.shown = damp(this.shown, 1, 8, rawDt);
    setStyle(this.root, 'pointer-events', 'auto');
    setStyle(this.root, 'opacity', this.shown.toFixed(3));

    this.inspection.update();
    const s = this.market.getHudState();
    this._updateBuild(s);
    this._pulse = Math.max(0, this._pulse - rawDt * 3);
    setText(this.creditsLabel, creditsText(s.credits));
    setStyle(this.creditsLabel, 'filter', this._pulse > 0 ? 'brightness(1.55)' : '');
    setText(this.waveLabel, this.wave > 0 ? `Wave ${this.wave} cleared` : '');

    // The pending spend: a hovered or focused supply, else the selection.
    const supplyToBuy = (id: string | null): MarketItem | undefined =>
      s.items.find((it): boolean => it.id === id && !isWeaponId(it.id) && it.action === 'buy');
    const pending =
      supplyToBuy(this._hoverId ?? this._focusId) ?? supplyToBuy(this.inspection.activeId);
    const cost = pending?.cost ?? s.build?.total ?? 0;
    const affordable = pending?.affordable ?? s.build?.affordable ?? true;
    for (let i = 0; i < this.cards.length; i++) {
      const it = s.items.at(i);
      const { price, count, supply } = this.cards[i];
      if (!it) continue;
      if (!supply) {
        const owned = it.action === 'equipped';
        setText(count, owned ? 'Owned' : price);
        setClass(count, 'owned', owned);
        continue;
      }
      setText(count, stockText(it));
      const { btn, verb, pips, fill } = supply;
      if (fill) setStyle(fill, 'transform', `scaleX(${(it.level / 100).toFixed(3)})`);
      for (let p = 0; p < pips.length; p++)
        setClass(pips[p], 'on', p < Math.floor(it.level / it.step));
      setText(verb, it.action === 'max' ? 'Full' : 'Buy');
      btn.disabled = !it.affordable;
    }
    // The header previews the balance the pending spend leaves, or the shortfall.
    const left = s.credits - cost;
    setText(
      this.creditsAfter,
      !cost || !Number.isFinite(left)
        ? ''
        : affordable
          ? `→ ${creditsText(left)}`
          : `short ${creditsText(-left)}`
    );
    setClass(this.creditsAfter, 'short', !affordable);
  }

  dispose(): void {
    this.root.removeEventListener('click', this._onClick);
    this.root.removeEventListener('mouseover', this._onOver);
    this.root.removeEventListener('focusin', this._onFocus);
    this.disposed = true;
    this.capture.dispose();
    this.market.closeShop();
    removeEventListener('keydown', this._onKey);
    try {
      this.inspection.dispose();
    } finally {
      this.root.remove();
    }
  }
}

/** Independent post-wave countdown; uses raw time while the shop freezes simulation. */
export class MarketCountdown {
  shown = 0;
  value = '10';
  fraction = 1;
  readonly delay: number;
  constructor(delay: number) {
    this.delay = delay;
  }
  update(rawDt: number, marketIn: number): void {
    this.shown = damp(this.shown, marketIn > 0 ? 1 : 0, marketIn > 0 ? 14 : 9, rawDt);
    if (this.shown < 0.005) return;
    this.value = String(Math.max(1, marketIn));
    this.fraction = Number((Math.max(0, marketIn) / this.delay).toFixed(3));
  }
}

import assert from 'node:assert/strict';

import { PixiHud } from '../../src/ui/pixi-hud.ts';
import { fixture } from './fixture.ts';

interface UiElementState {
  removed: boolean;
  _owText?: string;
  _ows?: Map<string, string>;
  _owc?: Map<string, boolean>;
}

function elementStyle(): CSSStyleDeclaration {
  return fixture<CSSStyleDeclaration>({
    width: '',
    height: '',
    cssText: '',
    setProperty(): void {},
  });
}

function elementClasses(): DOMTokenList {
  const tokens = new Set<string>();
  return fixture<DOMTokenList>({
    toggle(token: string, force?: boolean): boolean {
      const present = force ?? !tokens.has(token);
      if (present) tokens.add(token);
      else tokens.delete(token);
      return present;
    },
    contains(token: string): boolean {
      return tokens.has(token);
    },
  });
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

/** Minimal native members are checked; unimplemented DOM dependencies fail on access. */
function uiElement(tag: string, ownerDocument: Document): HTMLElement {
  const children: Element[] = [];
  const attributes = new Map<string, Attr>();
  const members: Partial<HTMLElement & UiElementState> = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    tabIndex: -1,
    removed: false,
    hidden: false,
    clientWidth: 100,
    clientHeight: 100,
    style: elementStyle(),
    classList: elementClasses(),
    ownerDocument,
    children: fixture<HTMLCollection>({
      get length(): number {
        return children.length;
      },
      item(index: number): Element | null {
        return children[index] ?? null;
      },
      [Symbol.iterator](): ArrayIterator<Element> {
        return children.values();
      },
    }),
    attributes: fixture<NamedNodeMap>({
      get length(): number {
        return attributes.size;
      },
      item(index: number): Attr | null {
        return [...attributes.values()][index] ?? null;
      },
      [Symbol.iterator](): MapIterator<Attr> {
        return attributes.values();
      },
    }),
    appendChild<T extends Node>(child: T): T {
      assert(isElement(child), 'UI fixture only supports element children');
      children.push(child);
      return child;
    },
    onclick: null,
    onpointerover: null,
    append(): void {},
    prepend(): void {},
    setAttribute(name: string, value: string): void {
      attributes.set(name, fixture<Attr>({ name, value }));
    },
    getAttribute(name: string): string | null {
      return attributes.get(name)?.value ?? null;
    },
    addEventListener(): void {},
    removeEventListener(): void {},
    focus(): void {},
    remove(): void {
      this.removed = true;
    },
  };
  const optional: readonly ['_owText', '_ows', '_owc'] = ['_owText', '_ows', '_owc'];
  if (tag === 'canvas') {
    return fixture<HTMLCanvasElement & UiElementState>(
      {
        ...members,
        width: 0,
        height: 0,
        getContext(): null {
          return null;
        },
      },
      optional
    );
  }
  if (tag === 'input') {
    return fixture<HTMLInputElement & UiElementState>(
      {
        ...members,
        value: '0',
        type: 'text',
        min: '',
        max: '',
        step: '',
      },
      optional
    );
  }
  if (tag === 'dialog') {
    return fixture<HTMLDialogElement & UiElementState>(
      {
        ...members,
        open: false,
        showModal(): void {
          this.open = true;
        },
        close(): void {
          this.open = false;
        },
      },
      optional
    );
  }
  if (tag === 'button') {
    return fixture<HTMLButtonElement & UiElementState>(
      { ...members, type: 'button', value: '0' },
      optional
    );
  }
  return fixture<HTMLElement & UiElementState>(members, optional);
}

export function installUiDocument(): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  // Preserve Document's tag-specific API while checking each supported specialization above.
  function createElement<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K];
  function createElement<K extends keyof HTMLElementDeprecatedTagNameMap>(
    tag: K
  ): HTMLElementDeprecatedTagNameMap[K];
  function createElement(tag: string): HTMLElement;
  function createElement(tag: string): HTMLElement {
    return uiElement(tag, documentFixture);
  }
  const documentFixture: Document = fixture<Document>({
    createElement,
    pointerLockElement: null,
    fullscreenEnabled: false,
    body: fixture<HTMLElement>({ append(): void {} }),
    exitPointerLock(): void {},
    getElementById: (): null => null,
    addEventListener(): void {},
    removeEventListener(): void {},
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: documentFixture,
  });
  return (): void => {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else deleteGlobal('document');
  };
}

export function deleteGlobal(key: string): void {
  // Deleting an absent browser global is distinct from assigning undefined.
  assert(Reflect.deleteProperty(globalThis, key));
}

/** In-memory localStorage until `restore()`; `blocked` makes access throw like a sandboxed page. */
export function memoryStorage(): { items: Map<string, string>; blocked: boolean; restore(): void } {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = {
    items: new Map<string, string>(),
    blocked: false,
    restore(): void {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else deleteGlobal('localStorage');
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get(): Pick<Storage, 'getItem' | 'setItem'> {
      if (storage.blocked) throw new Error('blocked storage');
      return {
        getItem: (key: string): string | null => storage.items.get(key) ?? null,
        setItem: (key: string, value: string): void => void storage.items.set(key, value),
      };
    },
  });
  return storage;
}

/** Exercise retained presenters without initializing a GPU or bypassing class state. */
export function createRetainedHud(): PixiHud {
  // The production factory requires a device; construct the actual private class for CPU tests.
  const hud: unknown = Reflect.construct(PixiHud, []);
  assert(hud instanceof PixiHud);
  return hud;
}

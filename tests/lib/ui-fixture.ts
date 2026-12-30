import assert from 'node:assert/strict';

import { PixiHud } from '../../src/ui/pixi-hud.ts';
import { fixture } from './fixture.ts';

interface UiElementState {
  removed: boolean;
  _owText?: string;
  _ows?: Map<string, string>;
  _owc?: Map<string, boolean>;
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
    textContent: '',
    removed: false,
    clientWidth: 100,
    clientHeight: 100,
    style: fixture<CSSStyleDeclaration>({ setProperty(): void {} }),
    classList: fixture<DOMTokenList>({ toggle: (): boolean => true }),
    ownerDocument,
    children: fixture<HTMLCollection>({
      [Symbol.iterator](): ArrayIterator<Element> {
        return children.values();
      },
    }),
    appendChild<T extends Node>(child: T): T {
      assert(isElement(child), 'UI fixture only supports element children');
      children.push(child);
      return child;
    },
    onclick: null,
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

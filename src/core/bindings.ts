/** Static physical defaults. Gameplay consumers own the contextual state machines. */
export const DEFAULT_BINDINGS = {
  forward: ['KeyW'],
  back: ['KeyS'],
  left: ['KeyA'],
  right: ['KeyD'],
  jump: ['Space'],
  crouch: ['ControlLeft', 'ControlRight', 'KeyC'],
  prone: ['KeyZ'],
  sprint: ['ShiftLeft'],
  leanLeft: ['KeyQ'],
  leanRight: ['KeyE'],
  fire: ['Mouse0'],
  ads: ['Mouse2'],
  reload: ['KeyR'],
  fireMode: ['KeyB'],
  inspect: ['KeyI'],
  slot1: ['Digit1'],
  slot2: ['Digit2'],
  use: ['KeyT'],
  flashlight: ['KeyF'],
  laser: ['KeyL'],
  heal: ['KeyH'],
  grenade: ['KeyG'],
  radio: ['KeyX'],
  radioUp: ['ArrowUp'],
  radioDown: ['ArrowDown'],
  radioSend: ['Enter'],
  pause: ['Escape'],
} as const;

export type ActionId = keyof typeof DEFAULT_BINDINGS;
export type InputDevice = 'kbm' | 'gamepad' | 'touch';
type PhysicalBinding = (typeof DEFAULT_BINDINGS)[ActionId][number];

const GAMEPAD_LABELS: Readonly<Record<ActionId, readonly string[]>> = {
  forward: ['LS ↑'],
  back: ['LS ↓'],
  left: ['LS ←'],
  right: ['LS →'],
  jump: ['A'],
  crouch: ['B'],
  prone: ['Hold B'],
  sprint: ['LS'],
  leanLeft: ['LB'],
  leanRight: ['RB'],
  fire: ['RT'],
  ads: ['LT'],
  reload: ['X'],
  fireMode: ['D-Left'],
  inspect: ['D-Right'],
  slot1: ['Y'],
  slot2: ['Y'],
  use: ['X'],
  flashlight: ['D-Up'],
  laser: ['D-Down'],
  heal: ['D-Up'],
  grenade: ['RB'],
  radio: ['View'],
  radioUp: ['D-Up'],
  radioDown: ['D-Down'],
  radioSend: ['A'],
  pause: ['Menu'],
};

const TOUCH_LABELS: Readonly<Record<ActionId, readonly string[]>> = {
  forward: ['Stick'],
  back: ['Stick'],
  left: ['Stick'],
  right: ['Stick'],
  jump: ['JUMP'],
  crouch: ['CROUCH'],
  prone: ['PRONE'],
  sprint: ['SPRINT'],
  leanLeft: ['LEAN L'],
  leanRight: ['LEAN R'],
  fire: ['FIRE'],
  ads: ['ADS'],
  reload: ['RELOAD'],
  fireMode: ['MODE'],
  inspect: ['INSPECT'],
  slot1: ['PRIMARY'],
  slot2: ['SIDEARM'],
  use: ['USE'],
  flashlight: ['LIGHT'],
  laser: ['LASER'],
  heal: ['HEAL'],
  grenade: ['GRENADE'],
  radio: ['RADIO'],
  radioUp: ['PREV'],
  radioDown: ['NEXT'],
  radioSend: ['SEND'],
  pause: ['PAUSE'],
};

const BINDING_LABELS: Readonly<Record<PhysicalBinding, string>> = {
  KeyW: 'W',
  KeyS: 'S',
  KeyA: 'A',
  KeyD: 'D',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Enter: 'Enter',
  Space: 'Space',
  ControlLeft: 'Left Ctrl',
  ControlRight: 'Right Ctrl',
  KeyC: 'C',
  KeyZ: 'Z',
  ShiftLeft: 'Left Shift',
  KeyQ: 'Q',
  KeyE: 'E',
  Mouse0: 'LMB',
  Mouse2: 'RMB',
  KeyR: 'R',
  KeyB: 'B',
  KeyI: 'I',
  Digit1: '1',
  Digit2: '2',
  KeyT: 'T',
  KeyF: 'F',
  KeyL: 'L',
  KeyH: 'H',
  KeyG: 'G',
  KeyX: 'X',
  Escape: 'Esc',
};

export function bindingLabels(action: ActionId, device: InputDevice = 'kbm'): readonly string[] {
  if (device === 'gamepad') return GAMEPAD_LABELS[action];
  if (device === 'touch') return TOUCH_LABELS[action];
  return DEFAULT_BINDINGS[action].map((binding): string => BINDING_LABELS[binding]);
}

/** Includes every alias; single-binding actions also serve as prompt keycaps. */
export function bindingLabel(action: ActionId, device: InputDevice = 'kbm'): string {
  return bindingLabels(action, device).join(' / ');
}

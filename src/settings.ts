import { emit } from './event-emitter';
import { useStoryStore } from './store';
import { createNamespace, hasOwn, ownValue } from './utils/namespace';

/** What every setting type shares. */
interface SettingConfigBase {
  label: string;
  /** Plain text shown with the setting in `{settings-controls}`. */
  description?: string;
}

export interface ToggleConfig extends SettingConfigBase {
  default: boolean;
}

export interface ListConfig extends SettingConfigBase {
  options: string[];
  default: string;
}

export interface RangeConfig extends SettingConfigBase {
  min: number;
  max: number;
  step: number;
  default: number;
}

export type SettingDef =
  | { type: 'toggle'; config: ToggleConfig }
  | { type: 'list'; config: ListConfig }
  | { type: 'range'; config: RangeConfig };

const definitions = new Map<string, SettingDef>();
// No prototype, so a setting may be named `constructor` or `__proto__`:
// every name is plain storage (see utils/namespace.ts)
let values: Record<string, unknown> = createNamespace();
let storageLoaded = false;
let unsubscribeStoryData: (() => void) | null = null;
const startupWrites = new Map<string, unknown>();

const listeners = new Set<() => void>();
let revision = 0;

export const getSettingsRevision = (): number => revision;

function notify(): void {
  revision++;
  for (const listener of [...listeners]) listener();
}

/** Call `listener` after a definition or value changes; returns the unsubscribe. */
export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const SETTINGS_PREFIX = 'spindle.setting.';
const settingsPrefix = (ifid: string) =>
  `${SETTINGS_PREFIX}${JSON.stringify(ifid)}.`;
const legacySettingsKey = (ifid: string) => `spindle.${ifid}.settings`;

function storedValues(ifid: string): Record<string, unknown> {
  const stored = createNamespace();
  try {
    const raw = localStorage.getItem(legacySettingsKey(ifid));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
      Object.assign(stored, parsed);
  } catch {
    // ignore unavailable or corrupted data
  }
  const prefix = settingsPrefix(ifid);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      try {
        const name = key.slice(prefix.length);
        const entry = JSON.parse(raw);
        if (hasOwn(entry, 'value')) stored[name] = entry.value;
        else delete stored[name];
      } catch {
        // A damaged entry does not affect the other preferences.
      }
    }
  } catch {
    // storage unavailable
  }
  return stored;
}

function persist(ifid: string, name: string, value: unknown): void {
  try {
    // Independent writes also preserve unrelated settings when both tabs
    // write at the same time. The old settings object serves as a fallback.
    localStorage.setItem(
      `${settingsPrefix(ifid)}${name}`,
      JSON.stringify({ value }),
    );
  } catch {
    // storage unavailable or full: the setting holds for this session only
  }
}

function loadFromStorage(): void {
  if (storageLoaded) return;
  // Settings registered from Story JavaScript run before store.init(), when
  // the IFID (and thus the storage key) is not known yet. Defer the load
  // until story data arrives instead of reading `spindle.unknown.settings`.
  const ifid = useStoryStore.getState().storyData?.ifid;
  if (!ifid) {
    if (!unsubscribeStoryData) {
      unsubscribeStoryData = useStoryStore.subscribe((state) => {
        if (!state.storyData?.ifid) return;
        unsubscribeStoryData?.();
        unsubscribeStoryData = null;
        loadFromStorage();
      });
    }
    return;
  }
  storageLoaded = true;
  values = createNamespace(values, storedValues(ifid));
  // Explicit startup writes take precedence over persisted preferences.
  for (const [name, value] of startupWrites) {
    values[name] = value;
    persist(ifid, name, value);
  }
  startupWrites.clear();
}

/** Clear every story's stored settings before the new run starts. */
export function clearSettings(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith(SETTINGS_PREFIX) ||
        /^spindle\..*\.settings$/s.test(key)
      ) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Preferences can still be reset in memory when storage is unavailable.
  }
  values = createNamespace();
  for (const [name, def] of definitions) values[name] = def.config.default;
  startupWrites.clear();
  notify();
}

/** Register a setting, starting from its default unless it has a value. */
function define(name: string, def: SettingDef): void {
  definitions.set(name, def);
  if (!hasOwn(values, name)) values[name] = def.config.default;
  loadFromStorage();
  notify();
}

/** The value of setting `name` if it has the type of `fallback`, else that. */
function valueOf<T>(name: string, fallback: T): T {
  const v = ownValue(values, name);
  return typeof v === typeof fallback ? (v as T) : fallback;
}

export const settings = {
  addToggle(name: string, config: ToggleConfig): void {
    define(name, { type: 'toggle', config });
  },

  addList(name: string, config: ListConfig): void {
    define(name, { type: 'list', config });
  },

  addRange(name: string, config: RangeConfig): void {
    define(name, { type: 'range', config });
  },

  get(name: string): unknown {
    return ownValue(values, name);
  },

  getToggle(name: string): boolean {
    return valueOf(name, false);
  },

  getList(name: string): string {
    return valueOf(name, '');
  },

  getRange(name: string): number {
    return valueOf(name, 0);
  },

  /**
   * Update a value, notify the settings controls, then emit `settingchanged`.
   * Startup writes are persisted once the story IFID is available.
   * Setting a value it already has emits nothing.
   */
  set(name: string, value: unknown): void {
    loadFromStorage();
    const unchanged =
      hasOwn(values, name) &&
      (values[name] === value ||
        (values[name] !== values[name] && value !== value));
    values[name] = value;
    const ifid = useStoryStore.getState().storyData?.ifid;
    if (ifid) persist(ifid, name, value);
    else startupWrites.set(name, value);
    if (unchanged) return;
    notify();
    emit('settingchanged', name, value);
  },

  getAll(): Record<string, unknown> {
    return { ...values };
  },

  getDefinitions(): Map<string, SettingDef> {
    return definitions;
  },

  hasAny(): boolean {
    return definitions.size > 0;
  },
};

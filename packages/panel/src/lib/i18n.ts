import { useSyncExternalStore } from "react";

export type Lang = "zh" | "en";

const STORAGE_KEY = "ck.panel.lang";

interface BrowserGlobals {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  document?: { documentElement?: { lang?: string } };
}

function browserGlobals(): BrowserGlobals {
  return globalThis as unknown as BrowserGlobals;
}

function readInitialLang(): Lang {
  try {
    const store = browserGlobals().localStorage;
    if (store) {
      const saved = store.getItem(STORAGE_KEY);
      if (saved === "en" || saved === "zh") return saved;
    }
  } catch {
    // ignore storage access errors
  }
  return "zh";
}

let currentLang: Lang = readInitialLang();
const listeners = new Set<() => void>();

function syncDocumentLang(lang: Lang): void {
  const docEl = browserGlobals().document?.documentElement;
  if (docEl) {
    docEl.lang = lang === "en" ? "en" : "zh-CN";
  }
}

syncDocumentLang(currentLang);

export function getLang(): Lang {
  return currentLang;
}

export function isEn(): boolean {
  return currentLang === "en";
}

export function setLang(next: Lang): void {
  if (next === currentLang) return;
  currentLang = next;
  syncDocumentLang(next);
  try {
    browserGlobals().localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  for (const fn of listeners) fn();
}

export function toggleLang(): Lang {
  const next: Lang = currentLang === "zh" ? "en" : "zh";
  setLang(next);
  return next;
}

export function subscribeLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 根据当前语言返回中文或英文文本（默认中文，保证既有单测与 E2E 100% 兼容）。 */
export function tr<T = string>(zh: T, en: T): T {
  return currentLang === "en" ? en : zh;
}

/** 动态按当前语言代理键值映射（支持属性读取与 Object.keys / Object.entries）。 */
export function localizedRecord<K extends string, V>(zh: Record<K, V>, en: Record<K, V>): Record<K, V> {
  return new Proxy(zh, {
    get(_target, prop, receiver) {
      const active = currentLang === "en" ? en : zh;
      return Reflect.get(active, prop, receiver);
    },
    getOwnPropertyDescriptor(_target, prop) {
      const active = currentLang === "en" ? en : zh;
      return Reflect.getOwnPropertyDescriptor(active, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(zh);
    },
  });
}

export function useI18n() {
  const lang = useSyncExternalStore(subscribeLang, getLang, () => "zh" as Lang);
  return {
    lang,
    isEn: lang === "en",
    setLang,
    toggleLang,
    tr,
  };
}

import type { Verification } from "@cinlan/knowledge-sdk";

/** `sessionStorage` 的最小形状；测试里换成内存实现。 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY = "ck.panel.key";
const TEAM = "ck.panel.team";

/** 会话落盘的全部键。key 只进 sessionStorage，关掉标签页即失效（architecture.md §8）。 */
export const MEMORY_STORE_KEYS = [KEY, TEAM] as const;

export interface Session {
  readonly key: string | null;
  /** 当前团队的 slug。 */
  readonly currentTeam: string | null;
  /** `auth/verify` 的结果；只放内存，刷新后重取。 */
  readonly verification: Verification | null;
  saveKey(key: string): void;
  setCurrentTeam(team: string | null): void;
  setVerification(verification: Verification): void;
  clear(): void;
}

export function createSession(store: KeyValueStore): Session {
  let verification: Verification | null = null;

  const session: Session = {
    get key() {
      return store.getItem(KEY);
    },
    get currentTeam() {
      return store.getItem(TEAM);
    },
    get verification() {
      return verification;
    },
    saveKey(key) {
      store.setItem(KEY, key);
    },
    setCurrentTeam(team) {
      if (team === null) store.removeItem(TEAM);
      else store.setItem(TEAM, team);
    },
    setVerification(next) {
      verification = next;
      const current = store.getItem(TEAM);
      const mine = next.teams.some((t) => t.team === current);
      // System Admin 可以切到自己不在的团队（team/list 返回全部），所以只在没选过时给默认值。
      const keep = mine || (next.is_system_admin && current !== null);
      if (!keep) session.setCurrentTeam(next.teams[0]?.team ?? null);
    },
    clear() {
      verification = null;
      for (const k of MEMORY_STORE_KEYS) store.removeItem(k);
    },
  };
  return session;
}

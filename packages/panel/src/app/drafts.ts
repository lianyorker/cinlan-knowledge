import { createContext, useContext } from "react";
import type { Asset } from "@cinlan/knowledge-sdk";
import { useApp } from "./context.js";
import { useAsync } from "./ui.js";
import { tr } from "../lib/i18n.js";

type Candidate = Asset & { conflict?: boolean };

/** 一个冲突是一项待办。保留候选原文到打开对比抽屉时再读取。 */
export function useDraftQueue() {
  const { currentTeam, call, route } = useApp();
  const state = useAsync(async (signal) => {
    const items: Candidate[] = [];
    const seen = new Set<string>();
    let cursor = "";
    if (currentTeam) do {
      const page = await call("asset/list", { team: currentTeam, status: "draft", limit: 100, cursor }, { signal });
      for (const item of page.items) {
        if (item.conflict) {
          if (seen.has(item.title)) continue;
          seen.add(item.title);
        }
        items.push(item);
      }
      cursor = page.next_cursor;
    } while (cursor && route.name === "inbox" && !signal.aborted);
    return { team: currentTeam, items, more: !!cursor };
  }, [currentTeam, route.name]);
  const data = !state.loading && !state.error && state.data?.team === currentTeam ? state.data : null;
  return { ...state, items: data?.items ?? [], more: data?.more ?? false };
}

export const DraftContext = createContext<ReturnType<typeof useDraftQueue> | null>(null);
export function useDrafts() {
  const state = useContext(DraftContext);
  if (!state) throw new Error(tr("收件箱需要在面板内使用", "useDrafts must be used inside Shell"));
  return state;
}

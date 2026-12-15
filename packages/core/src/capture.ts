import type { Asset, AssetSource } from "@cinlan/knowledge-sdk";
import type { Principal } from "./access.js";
import type { Db } from "./db.js";
import { createAsset, reloadAsset, type CreateAssetInput } from "./asset.js";
import { requireTeamRole } from "./meta.js";
import { nowIso } from "./ids.js";
import { withTx } from "./tx.js";

function sessions(source: AssetSource): string[] {
  return [...new Set(source.session_ids ?? (source.session_id ? [source.session_id] : []))];
}

function addSession(source: AssetSource, sessionId: string, at: string): AssetSource {
  const ids = [...sessions(source), sessionId];
  return {
    ...source, session_id: ids[0], session_ids: ids, proof_count: ids.length,
    session_times: [...(source.session_times ?? []), { session_id: sessionId, at }],
  };
}

/** 只对会话记忆合并。原始版本是事实凭据，编辑后的内容不能借用原结论的支持。 */
export function captureCandidate(
  db: Db, principal: Principal, teamId: string, input: CreateAssetInput, sessionId?: string,
): Asset {
  requireTeamRole(db, teamId, principal.user.id, "member");
  return withTx(db, () => {
    if (input.type === "memory") {
      // 不受列表分页限制；已归档、改名或已采纳的原报告仍能识别重试。
      const rows = db.prepare(`
        SELECT a.id FROM asset a JOIN asset_version original ON original.asset_id=a.id AND original.version=1
        WHERE a.team_id=? AND a.owner_user_id=? AND a.type='memory' AND json_extract(a.source, '$.origin')='capture'
          AND (a.title=? OR a.current_version<>1)
          AND original.title=? AND original.content=?
        ORDER BY a.seq DESC
      `).all(teamId, principal.user.id, input.title, input.title, input.content) as { id: string }[];
      const matches = rows.map(({ id }) => reloadAsset(db, id));
      const replay = matches.find((a) => sessionId ? sessions(a.source).includes(sessionId) : sessions(a.source).length === 0);
      if (replay) return replay;
      const same = matches.find((a) => (a.status === "draft" || a.status === "active") && a.current_version === 1);
      if (same) {
        if (!sessionId) return same; // 无法证明独立来源，不增加支持。
        const now = nowIso();
        const source = addSession(same.source, sessionId, now);
        db.prepare("UPDATE asset SET source=?, updated_at=? WHERE id=?").run(JSON.stringify(source), now, same.id);
        return { ...same, source };
      }
      // 可选 slug 在同一所有者下唯一；不让旧候选占用的名字吞掉同名纠正。
      if (input.name && db.prepare(`SELECT 1 FROM asset WHERE team_id=? AND owner_user_id=? AND type='memory'
        AND name=? AND title=? AND json_extract(source, '$.origin')='capture'`).get(teamId, principal.user.id, input.name, input.title)) {
        input = { ...input, name: undefined };
      }
    }
    const source: AssetSource = { origin: "capture" };
    return createAsset(db, principal, teamId, { ...input, status: "draft" },
      sessionId ? addSession(source, sessionId, nowIso()) : source).asset;
  });
}

// 冲突是当前状态的派生值，不写入可共享 source。只比较同一所有者的会话记忆。
const liveCaptures = `type='memory' AND status IN ('draft', 'active') AND json_extract(source, '$.origin')='capture'`;

export function conflictTitles(db: Db, owner: string, team: string): Set<string> {
  const rows = db.prepare(`SELECT title FROM asset WHERE owner_user_id=? AND team_id=? AND ${liveCaptures}
    GROUP BY title HAVING count(*) > 1 AND sum(status='draft') > 0`).all(owner, team) as { title: string }[];
  return new Set(rows.map((row) => row.title));
}

export function captureGroup(db: Db, asset: Asset): Asset[] {
  if (asset.type !== "memory" || asset.source.origin !== "capture") return [asset];
  const rows = db.prepare(`SELECT id FROM asset WHERE owner_user_id=? AND team_id=? AND title=? AND ${liveCaptures}
    ORDER BY seq`).all(asset.owner_user_id, asset.team_id, asset.title) as { id: string }[];
  return rows.map(({ id }) => reloadAsset(db, id));
}

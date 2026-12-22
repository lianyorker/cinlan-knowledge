export const auditActions: Record<string, string> = {
  "asset/create": "新建资产",
  "asset/update": "更新资产",
  "asset/set-visibility": "变更可见范围",
  "asset/set-status": "变更资产状态",
  "asset/rollback": "回滚资产",
  "asset/import": "导入资产",
  "asset/purge": "永久删除资产",
  "asset/merge": "合并重复资产",
  "review/decide": "审批申请",
  "review/batch-decide": "批量审批申请",
  "review/withdraw": "撤回申请",
  "agent/ensure": "接入 Agent",
  "agent/create": "新建 Agent",
  "agent/update": "更新 Agent",
  "agent/archive": "归档 Agent",
  "agent/set-default-template": "设置默认模板",
  "loadout/bind": "绑定资产",
  "loadout/unbind": "解除绑定",
  "loadout/set": "保存配装",
  "loadout/sync-template": "同步模板",
  "loadout/release-manual": "释放手工槽位交由自动托管",
  "team/create": "新建团队",
  "team/update": "更新团队设置",
  "team/delete": "删除团队",
  "team-member/add": "添加团队成员",
  "team-member/remove": "移除团队成员",
  "team-member/set-role": "调整成员角色",
  "acl/grant": "授予访问权限",
  "acl/revoke": "撤销访问权限",
  "user/create": "新建用户",
  "user/create-with-key": "新建用户并签发密钥",
  "user/disable": "禁用用户",
  "user-key/create": "签发密钥",
  "user-key/rotate": "轮换密钥",
  "user-key/revoke": "吊销密钥",
  "system/backup": "备份系统",
  "system/compact": "压缩数据库空间",
  "embedding/put": "更新检索向量",
  "session/report": "提交会话草稿",
  "inbox/adopt": "采纳草稿",
  "asset/feedback": "提交效用反馈",
  "evolution/auto-adopt": "自动采纳实证草稿",
  "evolution/auto-archive": "自动归档陈旧草稿",
  "evolution/auto-demote": "负反馈自动降级",
  "evolution/auto-expire": "过期私有记忆自动降级",
  "evolution/auto-loadout": "自动工作记忆配装",
  "evolution/auto-tag": "自动归类主题标签",
  "evolution/auto-reflect": "自动蒸馏心智模型",
  "evolution/auto-link": "自动发现知识图谱关联",
  "cognitive/config-set": "更新自进化与模型配置",
  "cognitive/rebuild-embeddings": "重建语义向量索引",
  "session/extract": "对话自动提炼记忆草稿",
  "link/create": "建立知识图谱关联",
  "link/delete": "删除知识图谱关联",
};

export const auditTargets: Record<string, string> = {
  asset: "资产", agent: "Agent", review: "审批单", team: "团队", user: "用户", "user-key": "用户密钥", system: "系统",
};

export function auditWindow(since: string, until: string) {
  const start = since ? Date.parse(since) : -Infinity;
  const end = until ? Date.parse(until) + 59_999 : Infinity;
  if (!(start <= end)) return null;
  return {
    since: since ? new Date(start).toISOString() : undefined,
    until: until ? new Date(end).toISOString() : undefined,
  };
}

export function shortId(id: string) {
  return id.length > 16 ? `${id.slice(0, 5)}…${id.slice(-6)}` : id;
}

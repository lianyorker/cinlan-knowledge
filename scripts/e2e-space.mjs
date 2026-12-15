import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 只在 e2e-panel 的临时 Hub 下运行。截图可选，不包含登录页或任何真实账号。
export async function checkSpace({ page, call, team, key, agentId, base }) {
  const groups = [
    ["发布运维", "灰度发布手册", "回滚检查清单", "版本命名规则", "批次切换记录", "通知与交接", "发布前核对变更"],
    ["工程架构", "依赖关系", "搜索索引同步", "组件验收", "构建验证步骤", "面板路由约定", "数据迁移验收"],
    ["团队协作", "评审分工", "每周复盘", "文档负责人", "评审意见整理", "晨会安排"],
    ["个人偏好", "写作习惯", "会议提醒", "代码评审偏好", "个人周计划", "常用语言"],
  ];
  for (const [tag, ...titles] of groups) {
    for (const [index, title] of titles.entries()) {
      const { asset } = await call("asset/create", key, { team, type: index === 0 ? "wiki" : "memory",
        title, tags: [tag], content: `${title}，由负责人在每次变更后核对。` });
      if (index === 0) await call("loadout/bind", key, { agent_id: agentId, asset_id: asset.id,
        injection_mode: tag === "个人偏好" ? "tool" : "inject", priority: 20 });
    }
  }
  for (const [session_id, day] of [["planning", "周五"], ["updated", "周四"], ["updated", "周四"]]) {
    await call("session/report", key, { team, session_id, candidates: [
      { type: "memory", title: "周报截止时间", content: `周报${day}提交。`, tags: ["团队协作"] },
    ] });
  }
  const shotDir = process.env.CK_PANEL_SCREENSHOTS;
  async function layout(width, name) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: width < 600 ? 844 : 960, deviceScaleFactor: 1, mobile: false });
    await page.eval("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))");
    const overflow = await page.eval(`Array.from(document.querySelectorAll(".ck-main,.sp-grid,.sp-controls,.sp-card,.sp-rows,.sp-side"))
      .filter(e => e.clientWidth && e.scrollWidth > e.clientWidth+1).map(e => [e.className, e.clientWidth, e.scrollWidth])`);
    assert.deepEqual(overflow, [], `溢出 ${name} ${width} ${JSON.stringify(overflow)}`);
    if (shotDir && name) {
      mkdirSync(shotDir, { recursive: true });
      const { data } = await page.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(shotDir, `${name}.png`), Buffer.from(data, "base64"));
    }
  }
  await page.goto(`${base}/panel/space?view=map`);
  await page.waitText("主题星图");
  await page.waitText("记忆冲突");
  await page.waitText("字符占用");
  for (const width of [320, 360, 390, 568, 768, 850, 901, 1024, 1140, 1280, 1920, 1440]) {
    await layout(width, width === 390 ? "手机" : width === 1440 ? "记忆空间" : "");
    const missed = await page.eval(`Array.from(document.querySelectorAll(".sp-star")).filter(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !el.contains(hit);
    }).map(el => el.ariaLabel)`);
    assert.deepEqual(missed, [], `${width}px 无法点中的星点 ${missed.join(",")}`);
  }
  assert.equal(await page.eval(`document.querySelector(".ck-inbox-badge")?.textContent`), "1");
  assert.equal(await page.eval(`document.querySelectorAll(".sp-star").length`), 24);
  assert.equal(await page.eval(`document.querySelectorAll(".ck-topic-shortcuts button").length`), 5);
  await page.eval(`document.querySelector('[aria-label="放大星图"]').click()`);
  await page.waitText("125%");
  const { x, y } = await page.eval(`(() => { const r = document.querySelector(".space-sky").getBoundingClientRect(); return { x: r.x+r.width/2, y: r.y+12 }; })()`);
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x-90, y, button: "left", buttons: 1 });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x-90, y, button: "left", buttons: 0, clickCount: 1 });
  assert.ok(await page.eval(`document.querySelector(".space-sky").scrollLeft > 0`), "画布拖动未生效");
  await page.eval(`document.querySelector('[aria-label="复位星图"]').click()`);
  await page.waitText("100%");
  assert.equal(await page.eval(`document.querySelector(".space-sky").scrollLeft`), 0);
  await page.eval(`document.querySelector('[aria-label="切换深色主题"]').click()`);
  await layout(1440, "深色");
  await page.eval(`document.querySelector('[aria-label="切换浅色主题"]').click()`);
  await page.eval(`document.querySelector('.sp-star[aria-label="灰度发布手册"]').click()`);
  await page.waitText("由负责人在每次变更后核对");
  await page.eval(`document.querySelector('.sp-topic[title="发布运维"]').click()`);
  await page.waitText("1 个主题 · 6 条知识");
  assert.equal(await page.eval(`document.querySelectorAll(".sp-star").length`), 6);
  const activateTab = (name) => page.eval(`(() => {
    const tab = [...document.querySelectorAll('[role="tab"]')].find(b => b.textContent.trim() === ${JSON.stringify(name)});
    if (!tab) return false;
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  })()`);
  assert.ok(await activateTab("列表"));
  await page.waitText("灰度发布手册");
  assert.equal(await page.eval(`document.querySelectorAll("button.sp-line").length`), 6);
  assert.ok(await activateTab("时间线"));
  await page.waitText("灰度发布手册");
  assert.equal(await page.eval(`document.querySelectorAll(".sp-timeline button").length`), 6);
  await page.eval(`document.querySelector('.sp-task[data-conflict="true"]').click()`);
  await page.waitText("同名记忆冲突");
  await page.waitText("周报周四提交。");
  assert.equal(await page.eval(`document.querySelectorAll(".ck-inbox-choice").length`), 2);
  assert.equal(await page.eval(`document.querySelectorAll(".ck-inbox-choice input:checked").length`), 0);
  await page.eval(`Array.from(document.querySelectorAll(".ck-inbox-choice")).find(e => e.textContent.includes("周四")).querySelector("input").click()`);
  await layout(1440, "记忆纠错");
  assert.ok(await page.clickButton("确认保留并归档其他版本"));
  await page.waitGone("同名记忆冲突");
  await page.waitText("暂时没有需要处理的事项");
  assert.equal(await page.eval(`document.querySelector(".ck-inbox-badge")`), null);
  await page.goto(`${base}/panel/search`);
  await page.waitText("检索身份");
  assert.ok(await page.fillSelector('input[aria-label="检索关键词"]', "周报"));
  assert.ok(await page.clickButton("检索"));
  await page.waitText("返回 1 条结果");
  await page.waitText("周报周四提交。");
  assert.equal(await page.eval(`document.body.innerText.includes("周报周五提交。")`), false);
  assert.ok(await page.clickButton("查看来源"));
  await page.waitText("会话采集");
  await layout(390, "检索");
  await layout(1440, "");
  console.log("PASS 记忆空间：真实标签、三视图联动、明确采纳纠正、检索与来源");
  await page.goto(`${base}/panel/inbox`);
  await page.waitText("收件箱是空的");
  assert.ok(await page.clickButton("记忆冲突"));
  await page.waitText("暂无待核对的冲突");
  assert.ok(await page.clickButton("团队审批"));
  await page.waitText("当前没有待办的审批");
  assert.ok(await page.clickButton("我的申请"));
  await page.waitText("我的申请 · 查看审核结果");
  for (let i = 0; i < 59; i++) {
    await call("asset/create", key, { team, type: "memory", tags: ["归集验证"], title: `分页验证 ${i}`, content: `分页记录 ${i}` });
  }
  await page.goto(`${base}/panel/space?view=map`);
  await page.waitText("6 个主题 · 84 条知识");
  assert.equal(await page.eval(`document.querySelectorAll(".sp-star").length`), 0);
  await page.eval(`document.querySelector('.sp-topic[title="归集验证"]').click()`);
  await page.waitText("1 个主题 · 59 条知识");
  const visited = new Set();
  for (let i = 1; i <= 3; i++) {
    await page.waitText(`第 ${i} 页`);
    for (const name of await page.eval(`Array.from(document.querySelectorAll(".sp-star"), el => el.ariaLabel)`)) visited.add(name);
    if (i !== 3) assert.ok(await page.clickButton("下一页"));
  }
  assert.equal(visited.size, 59, "聚合后的按钮应可逐页访问全部记录");
  console.log("PASS 84 条知识聚合，按主题翻页访问全部 59 条记录，收件箱分组");
}

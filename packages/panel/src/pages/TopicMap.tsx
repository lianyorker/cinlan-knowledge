import { useRef, useState, type CSSProperties } from "react";
import { Expand, Minimize, Minus, Plus, Tag } from "lucide-react";
import type { Asset } from "@cinlan/knowledge-sdk";
import { MAX_STARS, ORBIT_INNER, ORBIT_OUTER, orbit, primaryTopic, topicMass, topicName, total, type Topic } from "../lib/space.js";

interface MapProps {
  topics: Topic[];
  rows: Asset[];
  topic?: string;
  selected?: string;
  select(id: string): void;
  filter(topic?: string): void;
  toList(): void;
}

const colors = ["#6457dc", "#099689", "#dc8238", "#bd5db4", "#4684ce", "#879444"];
export function hue(index: number): CSSProperties {
  return { "--topic": colors[Math.max(0, index) % colors.length] } as CSSProperties;
}

/** 标签是唯一关系依据。每格嵌正方形舞台保持正圆轨道；超过 80 条时聚合展示，打开主题再看具体节点。 */
export function TopicMap({ topics, rows, topic, selected, select, filter, toList }: MapProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hover, setHover] = useState<Asset>();
  const [expanded, setExpanded] = useState(false);
  const shown = topics.filter((t) => topic === undefined || topic === t.topic);
  const count = total(shown);
  const grouped = count > MAX_STARS && topic === undefined;
  const groupedRows = new Map<string, Asset[]>();
  for (const a of rows) {
    const key = primaryTopic(a);
    if (!groupedRows.has(key)) groupedRows.set(key, []);
    groupedRows.get(key)!.push(a);
  }
  const compact = shown.length > 6;
  const perTopic = shown.length === 1 ? 20 : compact ? 8 : 10;
  const displayed = grouped ? 0 : shown.reduce((n, t) => n + Math.min(groupedRows.get(t.topic)?.length ?? 0, perTopic), 0);
  const maxSize = Math.max(1, ...shown.map((t) => t.count));
  const layoutMode = shown.length === 1 ? "one" : shown.length === 2 || shown.length === 4 ? "pair" : compact ? "compact" : "multi";
  const onSelect = (asset: Asset) => {
    if (expanded) dialog.current?.close();
    select(asset.id);
  };
  const plot = (large: boolean) => (
    <div className="space-atlas-inner">
      <header><h2>主题星图</h2><small>{shown.length} 个主题 · {count} 条知识</small>
        {topic !== undefined && <button className="sp-link" onClick={() => { if (large) dialog.current?.close(); filter(); }}>全部主题</button>}
        <button className="sp-icon" aria-label={large ? "收起星图" : "展开星图"} onClick={() => {
          if (large) dialog.current?.close();
          else { setExpanded(true); dialog.current?.showModal(); }
        }}>{large ? <Minimize /> : <Expand />}</button>
      </header>
      <div className="space-sky" tabIndex={0} role="region" aria-label="主题星图，可拖动或使用方向键滚动"
        data-zoomed={zoom > 1}
        onPointerDown={(event) => {
          if (event.pointerType !== "mouse" || event.button !== 0 || (event.target as Element).closest("button")) return;
          const canvas = event.currentTarget;
          if (canvas.scrollWidth <= canvas.clientWidth && canvas.scrollHeight <= canvas.clientHeight) return;
          pan.current = { x: event.clientX, y: event.clientY, left: canvas.scrollLeft, top: canvas.scrollTop };
          canvas.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = pan.current;
          if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
        }}
        onLostPointerCapture={() => { pan.current = null; }}>
        <div className={`space-clusters is-${layoutMode}${shown.length === 1 ? " is-one" : ""}${compact ? " is-compact" : ""}`}
          style={{ width: `${zoom * 100}%`, minHeight: `${zoom * 100}%`, "--zoom": zoom } as CSSProperties}>
          {shown.map(({ topic: tag, count: size }) => {
            const entries = groupedRows.get(tag) ?? [];
            const dots = grouped ? [] : entries.slice(0, perTopic);
            const points = dots.map((_, i) => orbit(dots.length, i));
            const mass = topicMass(size, maxSize);
            const hasInner = dots.length > 10;
            const hasLit = dots.some((d) => hover === d || selected === d.id);
            const groupStyle = { ...hue(topics.findIndex((x) => x.topic === tag)), "--mass": mass } as CSSProperties;
            return <section className="sp-group" key={tag} style={groupStyle}>
              <div className={`sp-stage${grouped ? " is-grouped" : ""}`}>
                <svg aria-hidden="true" viewBox="0 0 100 100" className={hasLit ? "has-lit" : undefined}>
                  <circle className="sp-ring sp-ring-outer" cx="50" cy="50" r={ORBIT_OUTER} />
                  <circle className={`sp-ring sp-ring-inner${hasInner ? " is-active" : ""}`} cx="50" cy="50" r={ORBIT_INNER} />
                  {points.map(({ x, y }, i) => <path key={dots[i]!.id} className={hover === dots[i] || selected === dots[i]?.id ? "lit" : ""}
                    d={`M50 50 Q${(50 + x) / 2 + (y - 50) * 0.12} ${(50 + y) / 2 - (x - 50) * 0.12} ${x} ${y}`} />)}
                </svg>
                <button type="button" className="sp-topic" title={topicName(tag)} onClick={() => {
                  if (large) dialog.current?.close();
                  if (topic === tag) toList(); else filter(tag);
                }}><Tag /><span>{topicName(tag)}</span><b>{size}</b></button>
                {dots.map((a, i) => <button key={a.id} type="button" className="sp-star" data-kind={a.type}
                  style={{ left: `${points[i]!.x}%`, top: `${points[i]!.y}%` }}
                  aria-label={a.title} aria-pressed={a.id === selected} onClick={() => onSelect(a)}
                  onMouseEnter={() => setHover(a)} onMouseLeave={() => setHover(undefined)}
                  onFocus={() => setHover(a)} onBlur={() => setHover(undefined)}><span /></button>)}
              </div>
            </section>;
          })}
        </div>
      </div>
      <footer><div className="sp-map-caption">{hover ? `${hover.title} · v${hover.current_version}` : grouped
        ? "已按首个标签聚合，点击主题查看知识"
        : `按首个标签分组，展示 ${displayed} 个星点${displayed < count && topic === undefined ? "，点击主题查看更多" : ""}`}</div>
        <div className="sp-scale">
          <button aria-label="缩小星图" onClick={() => setZoom(zoom - 0.25)} disabled={zoom <= 1}><Minus /></button>
          <button aria-label="复位星图" onClick={(event) => {
            setZoom(1);
            event.currentTarget.closest(".space-atlas-inner")?.querySelector(".space-sky")?.scrollTo(0, 0);
          }}>{zoom * 100}%</button>
          <button aria-label="放大星图" onClick={() => setZoom(zoom + 0.25)} disabled={zoom >= 2.5}><Plus /></button>
        </div>
      </footer>
    </div>
  );
  return <section className="sp-card space-atlas">
    {plot(false)}
    <dialog aria-label="展开的主题星图" ref={dialog} onClose={() => { setExpanded(false); setHover(undefined); }}>
      {expanded && plot(true)}
    </dialog>
  </section>;
}

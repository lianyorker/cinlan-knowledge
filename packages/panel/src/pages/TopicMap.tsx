import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Expand, Minimize, Minus, Orbit, Pause, Play, Plus, RotateCw, Tag } from "lucide-react";
import type { Asset } from "@cinlan/knowledge-sdk";
import { assetTypeLabel } from "../lib/format.js";
import { deliveryStatus, MAX_STARS, primaryTopic, topicName, total, type Receipt, type Topic } from "../lib/space.js";
import {
  computeConstellationLayout,
  computeStarHeat,
  renderCosmosCanvas,
  type CognitiveTier,
  type LayoutTopicInput,
} from "../lib/nebula.js";

interface MapProps {
  topics: Topic[];
  rows: Asset[];
  receipt?: Receipt | null;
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

function tierOf(asset: Asset, receipt: Receipt | null | undefined): { tier: CognitiveTier; label: string } {
  const expired = asset.expires_at !== null && Date.parse(asset.expires_at) <= Date.now();
  if (expired || asset.status === "deprecated") {
    return { tier: "warn", label: expired ? "已过期" : "已弃用" };
  }
  const d = deliveryStatus(receipt ?? null, asset);
  if (d.tone === "direct") return { tier: "direct", label: d.label };
  if (d.tone === "catalog") return { tier: "catalog", label: d.label };
  if (d.tone === "warn") return { tier: "warn", label: d.label };
  return { tier: "pool", label: "检索池" };
}

interface StageCanvasProps {
  large: boolean;
  shown: Topic[];
  topics: Topic[];
  groupedRows: Map<string, Asset[]>;
  receipt: Receipt | null;
  grouped: boolean;
  compact: boolean;
  perTopic: number;
  zoom: number;
  yaw: number;
  pitch: number;
  onOrbitDrag(dx: number, dy: number): void;
  flowing: boolean;
  selected?: string;
  hover?: Asset;
  setHover(asset?: Asset): void;
  onSelect(asset: Asset): void;
  onTopicClick(tag: string): void;
}

function CosmosViewport({
  large, shown, topics, groupedRows, receipt, grouped, compact, perTopic, zoom, yaw, pitch,
  onOrbitDrag, flowing, selected, hover, setHover, onSelect, onTopicClick,
}: StageCanvasProps) {
  const skyRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ mode: "pan" | "orbit"; x: number; y: number; left: number; top: number } | null>(null);
  const [box, setBox] = useState<{ w: number; h: number }>({ w: 720, h: 440 });
  const [hoveredTopic, setHoveredTopic] = useState<string>();

  // 同步量测容器内部可用尺寸，避免 100% 缩放触发多余滚动条
  useLayoutEffect(() => {
    const el = skyRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setBox((prev) => (prev.w !== w || prev.h !== h ? { w, h } : prev));
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [large]);

  const stageW = zoom <= 1 ? box.w : Math.max(280, Math.round(box.w * zoom));
  const stageH = zoom <= 1 ? box.h : Math.max(320, Math.round(box.h * zoom));

  const topicInputs: LayoutTopicInput[] = useMemo(
    () =>
      shown.map(({ topic: tag, count: size }) => {
        const entries = groupedRows.get(tag) ?? [];
        const dots = grouped ? [] : entries.slice(0, perTopic);
        return {
          topic: tag,
          count: size,
          colorIndex: Math.max(0, topics.findIndex((x) => x.topic === tag)),
          stars: dots.map((a) => {
            const { tier } = tierOf(a, receipt);
            return {
              id: a.id,
              title: a.title,
              type: a.type,
              tier,
              heat: computeStarHeat({
                layer: a.layer,
                type: a.type,
                tier,
                usageCount: a.usage_count,
                proofCount: a.source.proof_count,
                updatedAt: a.updated_at,
              }),
              tags: a.tags,
            };
          }),
        };
      }),
    [shown, topics, groupedRows, receipt, grouped, perTopic],
  );

  const assetById = useMemo(() => {
    const map = new Map<string, Asset>();
    for (const entries of groupedRows.values()) {
      for (const a of entries) map.set(a.id, a);
    }
    return map;
  }, [groupedRows]);

  const layout = useMemo(
    () =>
      computeConstellationLayout({
        width: stageW,
        height: stageH,
        topics: topicInputs,
        yawOffset: yaw,
        pitchOffset: pitch,
        grouped,
        compact,
      }),
    [stageW, stageH, topicInputs, yaw, pitch, grouped, compact],
  );

  // 悬停/选中时高亮被突触连接的兄弟星点
  const linkedStars = useMemo(() => {
    const activeId = hover?.id ?? selected;
    const set = new Set<string>();
    if (!activeId) return set;
    for (const syn of layout.synapses) {
      if (syn.fromStarId === activeId && syn.toStarId) set.add(syn.toStarId);
      else if (syn.toStarId === activeId) set.add(syn.fromStarId);
    }
    return set;
  }, [layout.synapses, hover?.id, selected]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(stageW * dpr);
    canvas.height = Math.round(stageH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = () => document.documentElement.dataset.theme === "dark";
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let frame = 0;
    const start = performance.now();

    const paint = (now: number) => {
      renderCosmosCanvas(ctx, layout, {
        timeSec: flowing && !reduced ? (now - start) * 0.001 : 0,
        dark: isDark(),
        hoveredId: hover?.id,
        selectedId: selected,
        hoveredTopic,
      });
    };
    paint(start);

    if (!flowing || reduced) {
      const mo = new MutationObserver(() => paint(performance.now()));
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => mo.disconnect();
    }

    const tick = (now: number) => {
      paint(now);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [layout, stageW, stageH, flowing, hover?.id, selected, hoveredTopic]);

  const hoverMeta = hover ? tierOf(hover, receipt) : null;

  return (
    <div
      ref={skyRef}
      className="space-sky sp-cosmos-sky"
      tabIndex={0}
      role="region"
      aria-label="主题星图，可拖动旋转或缩放后平移"
      data-zoomed={zoom > 1}
      onPointerDown={(event) => {
        if (event.pointerType !== "mouse" || event.button !== 0 || (event.target as Element).closest("button")) return;
        const canvas = event.currentTarget;
        const canPan = zoom > 1 && (canvas.scrollWidth > canvas.clientWidth || canvas.scrollHeight > canvas.clientHeight);
        drag.current = {
          mode: canPan ? "pan" : "orbit",
          x: event.clientX,
          y: event.clientY,
          left: canvas.scrollLeft,
          top: canvas.scrollTop,
        };
        canvas.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const cur = drag.current;
        if (!cur || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        if (cur.mode === "pan") {
          event.currentTarget.scrollTo(cur.left + cur.x - event.clientX, cur.top + cur.y - event.clientY);
        } else {
          const dx = event.clientX - cur.x;
          const dy = event.clientY - cur.y;
          cur.x = event.clientX;
          cur.y = event.clientY;
          onOrbitDrag(dx, dy);
        }
      }}
      onLostPointerCapture={() => { drag.current = null; }}
    >
      <div
        className={`sp-cosmos-stage${layout.single ? " is-one" : ""}${compact ? " is-compact" : ""}${grouped ? " is-grouped" : ""}`}
        style={{ width: `${stageW}px`, height: `${stageH}px` }}
      >
        <canvas ref={canvasRef} className="sp-cosmos-canvas" aria-hidden="true" />
        {layout.topics.map((tp) => (
          <button
            key={tp.topic}
            type="button"
            className="sp-topic sp-cosmos-topic"
            title={topicName(tp.topic)}
            style={{
              left: `${tp.x}px`,
              top: `${tp.y}px`,
              "--cosmos": tp.color.hex,
              "--mass": tp.mass,
              "--depth": tp.depthScale,
            } as CSSProperties}
            onMouseEnter={() => setHoveredTopic(tp.topic)}
            onMouseLeave={() => setHoveredTopic(undefined)}
            onFocus={() => setHoveredTopic(tp.topic)}
            onBlur={() => setHoveredTopic(undefined)}
            onClick={() => onTopicClick(tp.topic)}
          >
            <Tag />
            <span>{topicName(tp.topic)}</span>
            <b>{tp.count}</b>
          </button>
        ))}
        {layout.stars.map((s) => {
          const asset = assetById.get(s.id);
          if (!asset) return null;
          return (
            <button
              key={s.id}
              type="button"
              className="sp-star sp-cosmos-star"
              data-kind={s.type}
              data-tier={s.tier}
              data-linked={linkedStars.has(s.id) || undefined}
              style={{
                left: `${s.x}px`,
                top: `${s.y}px`,
                "--cosmos": s.color.hex,
                "--depth": s.depthScale,
                "--heat": s.heat,
              } as CSSProperties}
              aria-label={asset.title}
              aria-pressed={asset.id === selected}
              onClick={() => onSelect(asset)}
              onMouseEnter={() => setHover(asset)}
              onMouseLeave={() => setHover(undefined)}
              onFocus={() => setHover(asset)}
              onBlur={() => setHover(undefined)}
            >
              <span />
            </button>
          );
        })}
      </div>
      {hover && hoverMeta && (
        <div className="sp-cosmos-hud" aria-hidden="true">
          <div className="sp-cosmos-hud-head">
            <span className="sp-cosmos-hud-tier" data-tier={hoverMeta.tier}>{hoverMeta.label}</span>
            <small>{assetTypeLabel(hover.type)}{hover.layer ? ` · ${hover.layer}` : ""} · v{hover.current_version}</small>
          </div>
          <strong>{hover.title}</strong>
          {hover.summary && <p>{hover.summary}</p>}
          {hover.tags.length > 0 && (
            <div className="sp-cosmos-hud-tags">
              {hover.tags.slice(0, 4).map((t) => <span key={t}>#{t}</span>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 深空星云 × 3D 莫比乌斯环 × 跨主题神经突触认知星图。 */
export function TopicMap({ topics, rows, receipt = null, topic, selected, select, filter, toList }: MapProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(1);
  const [yaw, setYaw] = useState(0);
  const [pitch, setPitch] = useState(0);
  const [flowing, setFlowing] = useState(true);
  const [hover, setHover] = useState<Asset>();
  const [expanded, setExpanded] = useState(false);

  const shown = topics.filter((t) => topic === undefined || topic === t.topic);
  const count = total(shown);
  const grouped = count > MAX_STARS && topic === undefined;
  const groupedRows = useMemo(() => {
    const map = new Map<string, Asset[]>();
    for (const a of rows) {
      const key = primaryTopic(a);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(a);
    }
    return map;
  }, [rows]);

  const compact = shown.length > 6;
  const perTopic = shown.length === 1 ? 20 : compact ? 8 : 10;
  const displayed = grouped ? 0 : shown.reduce((n, t) => n + Math.min(groupedRows.get(t.topic)?.length ?? 0, perTopic), 0);

  const onSelect = (asset: Asset) => {
    if (expanded) dialog.current?.close();
    select(asset.id);
  };

  const onOrbitDrag = (dx: number, dy: number) => {
    setYaw((prev) => prev + dx * 0.0085);
    setPitch((prev) => Math.max(-0.42, Math.min(0.42, prev + dy * 0.006)));
  };

  const plot = (large: boolean) => (
    <div className="space-atlas-inner sp-cosmos-shell">
      <header>
        <h2 className="sp-cosmos-title"><Orbit />主题星图</h2>
        <small>{shown.length} 个主题 · {count} 条知识</small>
        {topic !== undefined && (
          <button className="sp-link" onClick={() => { if (large) dialog.current?.close(); filter(); }}>全部主题</button>
        )}
        <div className="sp-cosmos-tools">
          <button
            className="sp-icon"
            title="旋转莫比乌斯视角"
            aria-label="旋转莫比乌斯视角"
            onClick={() => setYaw((v) => v + Math.PI / 6)}
          >
            <RotateCw />
          </button>
          <button
            className="sp-icon"
            title={flowing ? "暂停星云流光" : "开启星云流光"}
            aria-label={flowing ? "暂停星云流光" : "开启星云流光"}
            onClick={() => setFlowing((v) => !v)}
          >
            {flowing ? <Pause /> : <Play />}
          </button>
          <button
            className="sp-icon"
            aria-label={large ? "收起星图" : "展开星图"}
            onClick={() => {
              if (large) dialog.current?.close();
              else { setExpanded(true); dialog.current?.showModal(); }
            }}
          >
            {large ? <Minimize /> : <Expand />}
          </button>
        </div>
      </header>
      <CosmosViewport
        large={large}
        shown={shown}
        topics={topics}
        groupedRows={groupedRows}
        receipt={receipt}
        grouped={grouped}
        compact={compact}
        perTopic={perTopic}
        zoom={zoom}
        yaw={yaw}
        pitch={pitch}
        onOrbitDrag={onOrbitDrag}
        flowing={flowing}
        selected={selected}
        hover={hover}
        setHover={setHover}
        onSelect={onSelect}
        onTopicClick={(tag) => {
          if (large) dialog.current?.close();
          if (topic === tag) toList(); else filter(tag);
        }}
      />
      <footer>
        <div className="sp-map-caption">
          {hover ? (
            `${hover.title} · v${hover.current_version}`
          ) : grouped ? (
            "已按首个标签聚合为深空星云，点击主题钻取记忆"
          ) : (
            <span className="sp-cosmos-legend">
              <span><i className="lg-direct" />全文注入</span>
              <span><i className="lg-catalog" />目录按需</span>
              <span><i className="lg-pool" />检索池</span>
              <span className="lg-meta">· 拖动旋转 3D 莫比乌斯环 · {displayed} 星点</span>
            </span>
          )}
        </div>
        <div className="sp-scale">
          <button aria-label="缩小星图" onClick={() => setZoom(zoom - 0.25)} disabled={zoom <= 1}><Minus /></button>
          <button
            aria-label="复位星图"
            onClick={(event) => {
              setZoom(1);
              setYaw(0);
              setPitch(0);
              event.currentTarget.closest(".space-atlas-inner")?.querySelector(".space-sky")?.scrollTo(0, 0);
            }}
          >
            {zoom * 100}%
          </button>
          <button aria-label="放大星图" onClick={() => setZoom(zoom + 0.25)} disabled={zoom >= 2.5}><Plus /></button>
        </div>
      </footer>
    </div>
  );

  return (
    <section className="sp-card space-atlas">
      {plot(false)}
      <dialog aria-label="展开的主题星图" ref={dialog} onClose={() => { setExpanded(false); setHover(undefined); }}>
        {expanded && plot(true)}
      </dialog>
    </section>
  );
}

"use client";

import { useCallback, useEffect, useId, useState, type RefObject } from "react";
import {
  computeBezierConnectorGeometry,
  getHandoffInfo,
  type BezierConnectorGeometry,
  type ChainEdge,
} from "@/lib/chain-utils";
import type { LindaTask, LogEntry } from "@/lib/schemas";

interface MeasuredConnector {
  id: string;
  geometry: BezierConnectorGeometry;
  badgeLabel: string;
  strokeColor: string;
  isPrimary: boolean;
}

interface ChainingOverlayProps {
  containerRef: RefObject<HTMLDivElement | null>;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  edges: ChainEdge[];
  tasks: LindaTask[];
  logs: LogEntry[];
  preferredDateKey?: string | null;
  subtleMode?: boolean;
  /** Increment or change when calendar layout/data/drawer changes */
  layoutVersion: string;
}

function pickBestElementForTask(
  elements: HTMLElement[],
  preferredDateKey?: string | null
): HTMLElement | null {
  if (elements.length === 0) return null;
  if (preferredDateKey) {
    const exact = elements.find(
      (el) => el.dataset.dateKey === preferredDateKey
    );
    if (exact) return exact;
  }
  // Prefer executed log chips over projected ones, otherwise pick the first visible
  const logEl = elements.find((el) => el.dataset.chipKind === "log");
  return logEl || elements[0];
}

export function ChainingOverlay({
  containerRef,
  scrollContainerRef,
  enabled,
  edges,
  tasks,
  logs,
  preferredDateKey,
  subtleMode = false,
  layoutVersion,
}: ChainingOverlayProps) {
  const markerUid = useId().replace(/:/g, "");
  const [connectors, setConnectors] = useState<MeasuredConnector[]>([]);
  const [svgSize, setSvgSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!enabled || !container || edges.length === 0) {
      setConnectors([]);
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const width = container.scrollWidth || containerRect.width;
    const height = container.scrollHeight || containerRect.height;
    if (width <= 0 || height <= 0) {
      setConnectors([]);
      return;
    }
    setSvgSize({ width, height });

    const nodeEls = Array.from(
      container.querySelectorAll<HTMLElement>("[data-chain-task-id]")
    );
    const elsByTask = new Map<string, HTMLElement[]>();
    for (const el of nodeEls) {
      const tid = el.dataset.chainTaskId;
      if (!tid) continue;
      const list = elsByTask.get(tid) || [];
      list.push(el);
      elsByTask.set(tid, list);
    }

    const taskMap = new Map<string, LindaTask>();
    for (const t of tasks) taskMap.set(t.id, t);

    // Filter out redundant transitive `mention` edges when an `after_task` path already connects from -> to
    const afterTaskAdj = new Map<string, string[]>();
    for (const edge of edges) {
      if (edge.kind === "after_task") {
        const list = afterTaskAdj.get(edge.fromTaskId) || [];
        list.push(edge.toTaskId);
        afterTaskAdj.set(edge.fromTaskId, list);
      }
    }
    const hasAfterTaskPath = (fromId: string, toId: string): boolean => {
      const visited = new Set<string>([fromId]);
      const queue: string[] = [fromId];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        for (const next of afterTaskAdj.get(curr) || []) {
          if (next === toId) return true;
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      return false;
    };

    const renderEdges = edges.filter(
      (edge) =>
        edge.kind === "after_task" ||
        !hasAfterTaskPath(edge.fromTaskId, edge.toTaskId)
    );

    const measured: MeasuredConnector[] = [];

    for (const edge of renderEdges) {
      const fromCandidates = elsByTask.get(edge.fromTaskId) || [];
      const toCandidates = elsByTask.get(edge.toTaskId) || [];
      if (fromCandidates.length === 0 || toCandidates.length === 0) continue;

      // Try matching on the same dateKey first (starting with preferredDateKey)
      let fromEl = pickBestElementForTask(fromCandidates, preferredDateKey);
      let toEl: HTMLElement | null = null;

      if (fromEl?.dataset.dateKey) {
        toEl =
          toCandidates.find(
            (el) => el.dataset.dateKey === fromEl!.dataset.dateKey
          ) || null;
      }
      if (!toEl) {
        toEl = pickBestElementForTask(toCandidates, preferredDateKey);
        if (toEl?.dataset.dateKey) {
          const sameDayFrom = fromCandidates.find(
            (el) => el.dataset.dateKey === toEl!.dataset.dateKey
          );
          if (sameDayFrom) fromEl = sameDayFrom;
        }
      }

      if (!fromEl || !toEl) continue;

      const r1 = fromEl.getBoundingClientRect();
      const r2 = toEl.getBoundingClientRect();
      if (r1.width === 0 || r1.height === 0 || r2.width === 0 || r2.height === 0) {
        continue;
      }

      const fromLocal = {
        left: r1.left - containerRect.left + container.scrollLeft,
        top: r1.top - containerRect.top + container.scrollTop,
        right: r1.right - containerRect.left + container.scrollLeft,
        bottom: r1.bottom - containerRect.top + container.scrollTop,
        width: r1.width,
        height: r1.height,
      };
      const toLocal = {
        left: r2.left - containerRect.left + container.scrollLeft,
        top: r2.top - containerRect.top + container.scrollTop,
        right: r2.right - containerRect.left + container.scrollLeft,
        bottom: r2.bottom - containerRect.top + container.scrollTop,
        width: r2.width,
        height: r2.height,
      };

      const handoff = getHandoffInfo(
        edge.fromTaskId,
        logs,
        fromEl.dataset.dateKey || preferredDateKey || undefined
      );
      const badgeHalfWidth = Math.max(
        34,
        Math.min(72, Math.round(handoff.badgeLabel.length * 3.4 + 14))
      );

      const geometry = computeBezierConnectorGeometry(
        fromLocal,
        toLocal,
        width,
        badgeHalfWidth
      );

      const sourceTask = taskMap.get(edge.fromTaskId);
      measured.push({
        id: `${edge.id}_${fromEl.dataset.dateKey || ""}_${toEl.dataset.dateKey || ""}`,
        geometry,
        badgeLabel: handoff.badgeLabel,
        strokeColor: sourceTask?.color || "#6366f1",
        isPrimary: edge.kind === "after_task",
      });
    }

    // Prevent vertical overlap between nearby .md pill badges
    measured.sort((a, b) => a.geometry.badgeY - b.geometry.badgeY);
    for (let i = 1; i < measured.length; i++) {
      const prev = measured[i - 1];
      const curr = measured[i];
      if (
        Math.abs(curr.geometry.badgeX - prev.geometry.badgeX) < 110 &&
        curr.geometry.badgeY - prev.geometry.badgeY < 22
      ) {
        curr.geometry = {
          ...curr.geometry,
          badgeY: prev.geometry.badgeY + 22,
        };
      }
    }

    setConnectors(measured);
  }, [containerRef, enabled, edges, tasks, logs, preferredDateKey]);

  useEffect(() => {
    if (!enabled) {
      setConnectors([]);
      return;
    }

    let rafId = requestAnimationFrame(measure);
    const scheduleMeasure = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };

    const container = containerRef.current;
    const scrollEl = scrollContainerRef?.current;

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && container) {
      ro = new ResizeObserver(scheduleMeasure);
      ro.observe(container);
    }

    window.addEventListener("resize", scheduleMeasure);
    scrollEl?.addEventListener("scroll", scheduleMeasure, { passive: true });
    container?.addEventListener("scroll", scheduleMeasure, { passive: true });

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      scrollEl?.removeEventListener("scroll", scheduleMeasure);
      container?.removeEventListener("scroll", scheduleMeasure);
    };
  }, [enabled, measure, containerRef, scrollContainerRef, layoutVersion]);

  if (!enabled || connectors.length === 0 || svgSize.width <= 0 || svgSize.height <= 0) {
    return null;
  }

  const arrowId = `linda-chain-arrow-${markerUid}`;

  return (
    <svg
      aria-hidden="true"
      data-testid="chaining-overlay"
      className="pointer-events-none absolute inset-0 z-25 overflow-visible"
      width={svgSize.width}
      height={svgSize.height}
      viewBox={`0 0 ${svgSize.width} ${svgSize.height}`}
    >
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="var(--brand)" />
        </marker>
      </defs>

      {connectors.map((c) => {
        const pillWidth = Math.max(66, Math.min(144, c.badgeLabel.length * 6.2 + 20));
        const pillHeight = 18;
        const opacity = subtleMode ? 0.55 : 0.95;

        return (
          <g key={c.id} opacity={opacity}>
            {/* Subtle halo for contrast over grid lines */}
            <path
              d={c.geometry.path}
              fill="none"
              stroke="var(--surface-panel)"
              strokeWidth={4.5}
              strokeLinecap="round"
              opacity={0.85}
            />
            {/* Main Bezier connector */}
            <path
              d={c.geometry.path}
              fill="none"
              stroke="var(--brand)"
              strokeWidth={c.isPrimary ? 2 : 1.5}
              strokeDasharray={c.isPrimary ? undefined : "4 3"}
              strokeLinecap="round"
              markerEnd={`url(#${arrowId})`}
            />
            {/* Source anchor dot */}
            <circle
              cx={c.geometry.startX}
              cy={c.geometry.startY}
              r={3}
              fill={c.strokeColor}
              stroke="var(--surface-panel)"
              strokeWidth={1.5}
            />
            {/* .md handoff pill badge */}
            {!subtleMode ? (
              <g
                transform={`translate(${c.geometry.badgeX - pillWidth / 2}, ${
                  c.geometry.badgeY - pillHeight / 2
                })`}
              >
                <rect
                  x={0}
                  y={0}
                  width={pillWidth}
                  height={pillHeight}
                  rx={9}
                  fill="var(--surface-panel)"
                  stroke="var(--brand)"
                  strokeWidth={1}
                />
                <text
                  x={pillWidth / 2}
                  y={pillHeight / 2 + 0.5}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="var(--brand)"
                  fontSize="9.5"
                  fontWeight="600"
                  fontFamily="JetBrains Mono, SF Mono, Menlo, monospace"
                >
                  {c.badgeLabel}
                </text>
              </g>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

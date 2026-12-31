"use client";

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ReadLink } from "@/lib/read-links";

interface Box {
  x: number;
  top: number;
  bottom: number;
}

interface Thread {
  key: string;
  color: string;
  path: string;
  start: { x: number; y: number };
}

/** Something the threads pass behind, so that they never cover its words. */
type Cover =
  | { d: string; transform: string }
  | { x: number; y: number; width: number; height: number };

function findCovers(root: HTMLElement, origin: DOMRect): Cover[] {
  const outlines = root.querySelectorAll<SVGPathElement>(
    "path[data-sticker-outline]"
  );
  const labels = root.querySelectorAll("[data-thread-behind]");
  return [
    ...[...outlines].flatMap((el): Cover[] => {
      const m = el.getScreenCTM();
      const d = el.getAttribute("d");
      if (!m || !d) return [];
      const x = m.e - origin.left;
      const y = m.f - origin.top;
      return [{ d, transform: `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${x} ${y})` }];
    }),
    ...[...labels].map((el): Cover => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return { x: left - origin.left, y: top - origin.top, width, height };
    }),
  ];
}

/** Arches over the days in between, or comes down from an earlier week. */
function connect(from: Box, to: Box): Pick<Thread, "path" | "start"> {
  const above = from.bottom < to.top;
  const start = { x: from.x, y: above ? from.bottom : from.top };
  const drop = to.top - start.y;
  const lift = above
    ? -Math.max(14, drop / 2)
    : Math.min(64, Math.max(22, Math.abs(to.x - from.x) * 0.16));
  // Stays above the stickers of the days in between until it gets there.
  const arrive = above ? Math.max(20, drop / 2) : lift + Math.max(0, drop);
  return {
    start,
    path: `M${start.x} ${start.y}C${start.x} ${start.y - lift} ${to.x} ${to.top - arrive} ${to.x} ${to.top}`,
  };
}

/** Draws a thin dotted thread between stickers that share a result. */
export function ReadThreads({
  links,
  children,
}: {
  links: ReadLink[];
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const maskId = useId();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [covers, setCovers] = useState<Cover[]>([]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const measure = () => {
      const origin = root.getBoundingClientRect();
      const find = (key: string): Box | null => {
        // A sticker hidden behind "+n" is represented by its day.
        const el =
          root.querySelector(`[data-sticker-key="${CSS.escape(key)}"]`) ??
          root.querySelector(`[data-date-key="${key.slice(0, 10)}"]`);
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        // The drawing is smaller than its square box.
        const body =
          el instanceof SVGElement
            ? el.querySelector("[data-sticker-body]")?.getBoundingClientRect()
            : undefined;
        const bottom =
          body && !el.hasAttribute("data-links") ? body.bottom : rect.bottom;
        return {
          x: rect.left + rect.width / 2 - origin.left,
          top: (body ?? rect).top - origin.top - 2,
          bottom: bottom - origin.top,
        };
      };
      setCovers(links.length > 0 ? findCovers(root, origin) : []);
      setThreads(
        links.flatMap(({ from, to, color }) => {
          const a = find(from);
          const b = find(to);
          return a && b
            ? [{ key: `${from}>${to}`, color, ...connect(a, b) }]
            : [];
        })
      );
    };
    measure();
    if (links.length === 0) return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [links]);

  return (
    <div ref={ref} className="relative">
      {children}
      {threads.length > 0 ? (
        <svg
          aria-hidden="true"
          data-testid="read-threads"
          className="linda-read-thread pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible"
        >
          <mask id={maskId} maskUnits="userSpaceOnUse" width="100%" height="100%">
            <rect width="100%" height="100%" fill="#fff" />
            {covers.map((cover, i) =>
              "d" in cover ? (
                <path key={i} {...cover} />
              ) : (
                <rect key={i} {...cover} />
              )
            )}
          </mask>
          {threads.map(({ key, color, path, start }) => (
            <g
              key={key}
              style={{ "--sticker-color": color } as React.CSSProperties}
            >
              <path d={path} mask={`url(#${maskId})`} />
              <circle cx={start.x} cy={start.y} r={3.5} />
            </g>
          ))}
        </svg>
      ) : null}
    </div>
  );
}

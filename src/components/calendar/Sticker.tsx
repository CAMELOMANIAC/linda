import {
  getStickerInk,
  getStickerLines,
  getStickerTilt,
  type StickerShape,
  type StickerStatus,
} from "@/lib/stickers";
import { layoutLinks, type StickerLink } from "@/lib/sticker-thread";

/** Outlines in a 100x100 box. */
export const SHAPE_PATHS: Record<StickerShape, string> = {
  sun: "M50 1L60 13L74 8L77 23L92 26L87 40L99 50L87 60L92 74L77 77L74 92L60 87L50 99L40 87L26 92L23 77L8 74L13 60L1 50L13 40L8 26L23 23L26 8L40 13Z",
  oval: "M2 50C2 27 23 13 50 13S98 27 98 50 77 87 50 87 2 73 2 50Z",
  ticket: "M4 20H96V40A10 10 0 0 0 96 60V80H4V60A10 10 0 0 0 4 40Z",
  arch: "M14 3V55C14 80 29 97 50 97S86 80 86 55V3Z",
  flower:
    "M50 11A16 16 0 0 1 77.6 22.4A16 16 0 0 1 89 50A16 16 0 0 1 77.6 77.6A16 16 0 0 1 50 89A16 16 0 0 1 22.4 77.6A16 16 0 0 1 11 50A16 16 0 0 1 22.4 22.4A16 16 0 0 1 50 11Z",
  pill: "M22 22H78A28 28 0 0 1 78 78H22A28 28 0 0 1 22 22Z",
};

/** Small drawings centred near (50, 30), above the title. */
const GLYPH_PATHS: Record<StickerShape, string> = {
  sun: "M50 18v-2M50 44v-2M36 30h2M62 30h2M41 21l1.5 1.5M59 21l-1.5 1.5M46 30a4 4 0 1 0 8 0a4 4 0 1 0-8 0",
  oval: "M38 34a12 12 0 0 1 24 0M44 34a6 6 0 0 1 12 0",
  ticket: "M42 36h16M42 30h16",
  arch: "M50 17q2 11 13 13q-11 2-13 13q-2-11-13-13q11-2 13-13z",
  flower: "M41 28a8 8 0 1 0 16 0a8 8 0 1 0-16 0M55 34l6 6",
  pill: "M53 24a7 7 0 1 0 6 11a6 6 0 0 1-6-11z",
};

const TITLE_LAYOUT: Record<StickerShape, { y: number; size: number }> = {
  sun: { y: 58, size: 15.5 },
  oval: { y: 57, size: 14 },
  ticket: { y: 56, size: 15.5 },
  arch: { y: 57, size: 14 },
  flower: { y: 59, size: 15 },
  pill: { y: 54, size: 14.5 },
};

const LINK_SCALE = 0.36;
const NO_LINKS: StickerLink[] = [];

interface StickerProps {
  title: string;
  shape: StickerShape;
  color: string;
  status: StickerStatus;
  /** Seed for the tilt; the same key always leans the same way. */
  tiltKey: string;
  /** Lets the calendar find this sticker, for picking and for threads. */
  stickerKey?: string;
  pixels: number;
  /** `auto` drops the title on phones, `mini` never shows it. */
  size?: "full" | "auto" | "mini";
  /** Follow-up tasks that hang from this sticker on a thread. */
  links?: StickerLink[];
  className?: string;
  style?: React.CSSProperties;
}

/** Decorative: the surrounding control carries the accessible name. */
export function Sticker({
  title,
  shape,
  color,
  status,
  tiltKey,
  stickerKey,
  pixels,
  size = "full",
  links = NO_LINKS,
  className = "",
  style,
}: StickerProps) {
  const ink = isStuck(status)
    ? status === "failed"
      ? "#14171c"
      : getStickerInk(color)
    : status === "missed"
      ? "var(--text-muted)"
      : "var(--text-primary)";
  const lines = getStickerLines(title);
  const layout = TITLE_LAYOUT[shape];
  const { visible, hidden, rest } = layoutLinks(links);
  const height = links.length ? 154 : 116;

  return (
    <svg
      aria-hidden="true"
      viewBox={`-8 -8 116 ${height}`}
      width={pixels}
      height={(pixels * height) / 116}
      data-sticker-key={stickerKey}
      data-status={status}
      data-stuck={isStuck(status)}
      data-size={size}
      data-links={links.length || undefined}
      className={`linda-sticker ${className}`}
      style={style}
    >
      {links.length ? (
        <g
          className="linda-thread"
          style={{ "--sticker-color": color } as React.CSSProperties}
        >
          {visible.flatMap((link) => [
            <path key={link.key} d={link.thread} />,
            <path key={`${link.key}-twist`} d={link.thread} />,
          ])}
        </g>
      ) : null}
      {visible.map((link) => (
        <g
          key={link.key}
          transform={`translate(${link.x} ${link.y}) scale(${LINK_SCALE}) translate(-50 -50)`}
        >
          <g transform={`rotate(${getStickerTilt(link.key) * 2} 50 50)`}>
            <Outline
              shape={link.shape}
              color={link.color}
              status={link.status}
              dashWidth={7}
            />
            {link.status === "failed" ? <FailedBadge scale={1.7} /> : null}
          </g>
        </g>
      ))}
      {hidden > 0 ? (
        <text
          x={rest.x}
          y={rest.y + 7}
          textAnchor="middle"
          fontSize={20}
          fontWeight={800}
          fill="var(--text-primary)"
        >
          +{hidden}
        </text>
      ) : null}
      <g
        data-sticker-body
        transform={`rotate(${getStickerTilt(tiltKey)} 50 50)`}
      >
        <Outline shape={shape} color={color} status={status} />
        {title ? (
          <path
            d={GLYPH_PATHS[shape]}
            className="linda-sticker-glyph"
            fill="none"
            stroke={ink}
            strokeWidth={2.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}
        <g className="linda-sticker-title" fill={ink}>
          {lines.map((line, i) => (
            <text
              key={i}
              x={50}
              y={
                layout.y +
                (lines.length === 1 ? layout.size / 2 : i * (layout.size + 1.5))
              }
              textAnchor="middle"
              fontSize={layout.size}
              fontWeight={800}
              letterSpacing={-0.5}
            >
              {line}
            </text>
          ))}
        </g>
        {status === "failed" ? <FailedBadge /> : null}
      </g>
    </svg>
  );
}

const isStuck = (status: StickerStatus) =>
  status !== "next" && status !== "missed";

function Outline({
  shape,
  color,
  status,
  dashWidth = 3.5,
}: Pick<StickerProps, "shape" | "color" | "status"> & {
  /** Links are drawn small, so their dashes need a wider line. */
  dashWidth?: number;
}) {
  const stuck = isStuck(status);
  return (
    <path
      data-sticker-outline
      d={SHAPE_PATHS[shape]}
      fill={
        status === "failed"
          ? "#c9cdd2"
          : stuck
            ? color
            : "var(--surface-panel)"
      }
      stroke={
        stuck
          ? "#ffffff"
          : status === "missed"
            ? "var(--border-strong)"
            : color
      }
      strokeWidth={stuck ? 10 : dashWidth}
      strokeDasharray={stuck ? undefined : `${dashWidth * 2} ${dashWidth * 1.5}`}
      strokeLinejoin="round"
      paintOrder="stroke"
    />
  );
}

function FailedBadge({ scale = 1 }: { scale?: number }) {
  return (
    <g transform={`translate(84 18) scale(${scale})`}>
      <circle r={17} fill="#c4231a" stroke="#ffffff" strokeWidth={4} />
      <path
        d="M-6 -6l12 12M6 -6L-6 6"
        stroke="#ffffff"
        strokeWidth={4.5}
        strokeLinecap="round"
      />
    </g>
  );
}

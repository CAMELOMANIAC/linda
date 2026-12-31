import { AlertTriangle, Info, Loader2 } from "lucide-react";

export interface Notice {
  id: string;
  tone: "bad" | "info";
  title: string;
  detail: string;
  action?: { label: string; onClick: () => void; busy?: boolean };
  secondaryAction?: { label: string; onClick: () => void; busy?: boolean };
  links?: Array<{ label: string; href: string }>;
}

function NoticeButton({
  action,
}: {
  action: NonNullable<Notice["action"]>;
}) {
  return (
    <button
      type="button"
      disabled={action.busy}
      onClick={action.onClick}
      className="linda-btn"
    >
      {action.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {action.label}
    </button>
  );
}

function NoticeIcon({ tone }: { tone: Notice["tone"] }) {
  return tone === "bad" ? (
    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger)]" />
  ) : (
    <Info className="mt-0.5 h-5 w-5 shrink-0 linda-muted" />
  );
}

/** Everything that needs the user, most urgent first. */
export function NoticeList({ notices }: { notices: Notice[] }) {
  if (notices.length === 0) return null;
  return (
    <section aria-label="확인할 일" className="linda-paper px-5 py-5 sm:px-6">
      <h2 className="text-xl font-extrabold tracking-tight">
        확인할 일 {notices.length}건
      </h2>
      <ul>
        {notices.map((notice) => (
          <li
            key={notice.id}
            role={notice.tone === "bad" ? "alert" : undefined}
            data-notice={notice.id}
            className="flex gap-3 border-t linda-border py-4 first:border-t-0 last:pb-0"
          >
            <NoticeIcon tone={notice.tone} />
            <div className="min-w-0 flex-1 space-y-2.5">
              <div>
                <strong className="font-bold">{notice.title}</strong>
                <p className="text-sm break-words linda-secondary">
                  {notice.detail}
                </p>
              </div>
              {notice.links?.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  target="_blank"
                  rel="noreferrer"
                  className="block truncate text-sm font-bold underline"
                >
                  {link.label}
                </a>
              ))}
              {notice.action || notice.secondaryAction ? (
                <div className="flex flex-wrap gap-2">
                  {notice.action ? <NoticeButton action={notice.action} /> : null}
                  {notice.secondaryAction ? (
                    <NoticeButton action={notice.secondaryAction} />
                  ) : null}
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One-line version for screens other than the calendar. */
export function NoticeBar({
  notices,
  onOpen,
}: {
  notices: Notice[];
  onOpen: () => void;
}) {
  if (notices.length === 0) return null;
  const [first] = notices;
  return (
    <div
      role={first.tone === "bad" ? "alert" : "status"}
      className="flex items-center gap-3 border-b linda-border linda-panel px-4 py-1.5 text-sm"
    >
      <NoticeIcon tone={first.tone} />
      <span className="min-w-0 flex-1 truncate">
        <strong className="font-bold">{first.title}</strong>{" "}
        <span className="linda-secondary">{first.detail}</span>
      </span>
      <button
        type="button"
        onClick={onOpen}
        className="min-h-11 shrink-0 cursor-pointer font-bold underline"
      >
        확인할 일 {notices.length}건 보기
      </button>
    </div>
  );
}

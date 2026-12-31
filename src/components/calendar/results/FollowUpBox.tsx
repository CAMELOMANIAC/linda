"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { Chip } from "../editor/fields";

const PRESETS = [
  { label: "3줄로 요약", text: "핵심 내용을 3줄로 요약해 주세요." },
  {
    label: "체크리스트로 바꾸기",
    text: "바로 실행할 수 있는 체크리스트로 바꿔 주세요.",
  },
  {
    label: "팀 공유용 글로 다듬기",
    text: "팀 메신저에 공유할 수 있는 짧은 글로 다듬어 주세요.",
  },
];

/** Asks a one-off follow-up task about the open result. */
export function FollowUpBox({
  onSend,
}: {
  onSend: (question: string) => Promise<void>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);

  const send = async () => {
    const question = text.trim();
    if (!question || sending) return;
    setSending(true);
    setNote(null);
    try {
      await onSend(question);
      setText("");
      setNote({
        bad: false,
        text: "답변을 요청했습니다. 끝나면 결과 목록 맨 위에 나타납니다.",
      });
    } catch (err) {
      setNote({
        bad: true,
        text: err instanceof Error ? err.message : "요청하지 못했습니다.",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="space-y-3 rounded-xl bg-[var(--surface-elevated)] p-4 max-sm:sticky max-sm:bottom-0 max-sm:-mx-5 max-sm:rounded-none max-sm:border-t linda-border max-sm:bg-[var(--surface-panel)] max-sm:px-3.5 max-sm:py-2.5 sm:p-5"
    >
      <label htmlFor={id} className="block text-[17px] font-bold max-sm:sr-only">
        이 결과에 이어서 묻기
      </label>
      <div className="flex flex-wrap gap-2 max-sm:hidden">
        {PRESETS.map((preset) => (
          <Chip
            key={preset.label}
            onClick={() => setText(preset.text)}
            className="text-[15px]"
          >
            {preset.label}
          </Chip>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="이어서 물어보세요"
          className="linda-input min-w-0 flex-1"
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          className="linda-btn linda-btn-primary shrink-0"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          보내기
        </button>
      </div>
      {note ? (
        <p
          role="status"
          className={`text-sm ${note.bad ? "text-[var(--danger)]" : "linda-secondary"}`}
        >
          {note.text}
        </p>
      ) : null}
    </form>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import type { OutputDocument } from "@/lib/schemas";

interface Loaded {
  key: string;
  doc?: OutputDocument;
  error?: string;
}

/** Loads one saved result file. A null path means the run saved no file. */
export function useOutputDocument(path: string | null | undefined) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Loaded | null>(null);
  const key = path ? `${attempt}:${path}` : null;

  useEffect(() => {
    if (!path || !key) return;
    let cancelled = false;
    fetch(`/api/outputs?path=${encodeURIComponent(path)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "결과를 불러오지 못했습니다.");
        }
        return data as OutputDocument;
      })
      .then((doc) => {
        if (!cancelled) setState({ key, doc });
      })
      .catch((err) => {
        if (cancelled) return;
        setState({
          key,
          error:
            err instanceof Error ? err.message : "결과를 불러오지 못했습니다.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [path, key]);

  const current = key && state?.key === key ? state : null;
  return {
    doc: current?.doc ?? null,
    error: current?.error ?? null,
    loading: key !== null && current === null,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}

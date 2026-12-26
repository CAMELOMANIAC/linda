"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

function getSystemScheme(): "light" | "dark" {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function getEffectiveScheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]'
  );
  const content = meta?.content;
  if (content === "dark" || content === "light") return content;
  return getSystemScheme();
}

export function ThemeToggle() {
  const [rendered, setRendered] = useState<"light" | "dark">("light");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    setRendered(getEffectiveScheme());

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => setRendered(getEffectiveScheme());
    const onStorage = (e: StorageEvent) => {
      if (e.key === "color-scheme") {
        const meta = document.querySelector<HTMLMetaElement>(
          'meta[name="color-scheme"]'
        );
        if (meta) meta.content = e.newValue ?? "light dark";
        setRendered(getEffectiveScheme());
      }
    };

    mq.addEventListener("change", onSystemChange);
    window.addEventListener("storage", onStorage);
    return () => {
      mq.removeEventListener("change", onSystemChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const toggle = () => {
    const current = getEffectiveScheme();
    const target: "light" | "dark" = current === "dark" ? "light" : "dark";
    const system = getSystemScheme();
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="color-scheme"]'
    );

    try {
      if (target === system) {
        localStorage.removeItem("color-scheme");
        if (meta) meta.content = "light dark";
      } else {
        localStorage.setItem("color-scheme", target);
        if (meta) meta.content = target;
      }
    } catch {
      if (meta) meta.content = target;
    }
    setRendered(target);
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={
        rendered === "dark" ? "라이트 모드로 전환" : "다크 모드로 전환"
      }
      title={rendered === "dark" ? "라이트 모드로 전환" : "다크 모드로 전환"}
      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border linda-border linda-panel linda-secondary transition hover:opacity-80 cursor-pointer"
    >
      {mounted && rendered === "dark" ? (
        <Sun className="h-4 w-4" />
      ) : (
        <Moon className="h-4 w-4" />
      )}
    </button>
  );
}

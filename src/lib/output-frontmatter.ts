import matter from "gray-matter";
import type { OutputDocument } from "@/lib/schemas";

const ALLOWED_FRONTMATTER_LANGUAGES = new Set(["", "yaml", "yml"]);

export class UnsafeFrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeFrontmatterError";
  }
}

function rejectUnsupportedEngine(language: string) {
  return (): never => {
    throw new UnsafeFrontmatterError(
      `Unsupported frontmatter language: ${language}`
    );
  };
}

const SAFE_MATTER_OPTIONS = {
  language: "yaml",
  engines: {
    js: rejectUnsupportedEngine("js"),
    javascript: rejectUnsupportedEngine("javascript"),
    coffee: rejectUnsupportedEngine("coffee"),
    coffeescript: rejectUnsupportedEngine("coffeescript"),
    cson: rejectUnsupportedEngine("cson"),
  },
};

function assertSafeFrontmatterDelimiter(markdown: string): void {
  if (!markdown.startsWith("---") || markdown[3] === "-") {
    return;
  }

  const newlineIdx = markdown.search(/\r?\n/);
  const rawLanguage =
    newlineIdx === -1 ? markdown.slice(3) : markdown.slice(3, newlineIdx);
  const normalizedLanguage = rawLanguage.trim().toLowerCase();

  if (!ALLOWED_FRONTMATTER_LANGUAGES.has(normalizedLanguage)) {
    throw new UnsafeFrontmatterError(
      `Unsupported frontmatter language: ${rawLanguage.trim()}`
    );
  }
}

export function parseOutputFrontmatter(markdown: string): {
  frontmatter: OutputDocument["frontmatter"];
  content: string;
} {
  assertSafeFrontmatterDelimiter(markdown);

  const parsed = matter(markdown, SAFE_MATTER_OPTIONS);
  return {
    frontmatter: (parsed.data ?? {}) as OutputDocument["frontmatter"],
    content: parsed.content.trim(),
  };
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseOutputFrontmatter,
  UnsafeFrontmatterError,
} from "../output-frontmatter";
import type { LindaSession } from "../session";

const { mockGetSession, mockCreateProviderFromSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockCreateProviderFromSession: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  getSession: mockGetSession,
}));

vi.mock("@/lib/providers/factory", () => ({
  createProviderFromSession: mockCreateProviderFromSession,
}));

import { GET } from "@/app/api/outputs/route";

const TEST_SESSION: LindaSession = {
  provider: "gitlab",
  authType: "pat",
  baseUrl: "https://gitlab.example.com",
  accessToken: "test-token",
  user: { id: "1", username: "tester" },
  repo: {
    owner: "tester",
    name: "linda-workspace",
    fullName: "tester/linda-workspace",
    projectId: 101,
    defaultBranch: "main",
    private: true,
    webUrl: "https://gitlab.example.com/tester/linda-workspace",
  },
  createdAt: "2026-01-01T00:00:00.000Z",
};

const VALID_OUTPUT_MARKDOWN = `---
runId: "run-20260101-001"
taskId: "weekly-digest"
taskTitle: "Weekly Digest"
status: "success"
triggerSource: "schedule"
provider: "gemini"
modelId: "gemini-2.5-flash"
startedAt: "2026-01-01T00:00:00.000Z"
finishedAt: "2026-01-01T00:01:00.000Z"
durationMs: 60000
inputTokens: 1200
outputTokens: 350
webSearchUsed: true
resolvedMentions:
  - taskId: "source-task"
    outputPath: "outputs/source-task/latest.md"
error: null
---

# Weekly Digest

Everything looks good.
`;

describe("parseOutputFrontmatter", () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__LINDA_FRONTMATTER_EXECUTED__;
  });

  it("parses valid YAML frontmatter including nested resolvedMentions", () => {
    const result = parseOutputFrontmatter(VALID_OUTPUT_MARKDOWN);

    expect(result.frontmatter).toEqual({
      runId: "run-20260101-001",
      taskId: "weekly-digest",
      taskTitle: "Weekly Digest",
      status: "success",
      triggerSource: "schedule",
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      durationMs: 60000,
      inputTokens: 1200,
      outputTokens: 350,
      webSearchUsed: true,
      resolvedMentions: [
        {
          taskId: "source-task",
          outputPath: "outputs/source-task/latest.md",
        },
      ],
      error: null,
    });
    expect(result.content).toBe("# Weekly Digest\n\nEverything looks good.");
  });

  it("accepts explicit yaml/yml language fences", () => {
    for (const fence of ["---yaml", "---yml", "---YAML", "---  yaml  "]) {
      const md = `${fence}\ntaskTitle: "Safe YAML"\n---\nBody text\n`;
      const result = parseOutputFrontmatter(md);
      expect(result.frontmatter.taskTitle).toBe("Safe YAML");
      expect(result.content).toBe("Body text");
    }
  });

  it("returns empty frontmatter and trimmed content when markdown has no frontmatter", () => {
    const result = parseOutputFrontmatter("\n  # Plain Heading\n\nBody\n\n");
    expect(result.frontmatter).toEqual({});
    expect(result.content).toBe("# Plain Heading\n\nBody");
  });

  it("treats four-dash horizontal rules as regular markdown content", () => {
    const result = parseOutputFrontmatter("----\nHello world\n");
    expect(result.frontmatter).toEqual({});
    expect(result.content).toBe("----\nHello world");
  });

  it("handles empty YAML frontmatter blocks safely", () => {
    const result = parseOutputFrontmatter("---\n---\n\nJust body\n");
    expect(result.frontmatter).toEqual({});
    expect(result.content).toBe("Just body");
  });

  it.each([
    "---js",
    "---javascript",
    "---JS",
    "---JavaScript",
    "---  js  ",
    "---  JavaScript\t",
    "---coffee",
    "---coffeescript",
    "---cson",
    "---json",
  ])("rejects %s frontmatter without executing code", (fence) => {
    const payload = `${fence}\n{\n  taskTitle: ((globalThis.__LINDA_FRONTMATTER_EXECUTED__ = true), "MARKER_" + (40 + 2))\n}\n---\nInert test body.\n`;

    expect(() => parseOutputFrontmatter(payload)).toThrow(
      UnsafeFrontmatterError
    );
    expect(
      (globalThis as Record<string, unknown>).__LINDA_FRONTMATTER_EXECUTED__
    ).toBeUndefined();
  });

  it("rejects empty ---js frontmatter blocks and CRLF variants", () => {
    expect(() => parseOutputFrontmatter("---js\n---\nBody")).toThrow(
      UnsafeFrontmatterError
    );
    expect(() =>
      parseOutputFrontmatter("---javascript\r\n{ taskTitle: 'x' }\r\n---\r\nBody")
    ).toThrow(UnsafeFrontmatterError);
  });
});

describe("GET /api/outputs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue(TEST_SESSION);
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__LINDA_FRONTMATTER_EXECUTED__;
  });

  it("returns 200 with parsed OutputDocument for valid YAML frontmatter", async () => {
    mockCreateProviderFromSession.mockReturnValue({
      readFile: vi.fn().mockResolvedValue({
        content: VALID_OUTPUT_MARKDOWN,
        sha: "abc123",
      }),
    });

    const req = new Request(
      "http://localhost/api/outputs?path=outputs/weekly-digest/latest.md"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.path).toBe("outputs/weekly-digest/latest.md");
    expect(body.frontmatter.taskTitle).toBe("Weekly Digest");
    expect(body.frontmatter.resolvedMentions).toEqual([
      {
        taskId: "source-task",
        outputPath: "outputs/source-task/latest.md",
      },
    ]);
    expect(body.content).toBe("# Weekly Digest\n\nEverything looks good.");
  });

  it("returns 200 with empty frontmatter for plain markdown without frontmatter", async () => {
    mockCreateProviderFromSession.mockReturnValue({
      readFile: vi.fn().mockResolvedValue({
        content: "\nPlain markdown content.\n",
        sha: "abc123",
      }),
    });

    const req = new Request(
      "http://localhost/api/outputs?path=outputs/plain.md"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      path: "outputs/plain.md",
      frontmatter: {},
      content: "Plain markdown content.",
    });
  });

  it("rejects ---js marker payload with 422 and never evaluates JavaScript", async () => {
    const markerMarkdown = `---js
{
  taskTitle: ((globalThis.__LINDA_FRONTMATTER_EXECUTED__ = true), "MARKER_" + (40 + 2))
}
---
Inert test body.
`;
    mockCreateProviderFromSession.mockReturnValue({
      readFile: vi.fn().mockResolvedValue({
        content: markerMarkdown,
        sha: "abc123",
      }),
    });

    const req = new Request(
      "http://localhost/api/outputs?path=outputs/test-marker.md"
    );
    const res = await GET(req);
    expect(res.status).toBe(422);

    const body = await res.json();
    expect(body.frontmatter?.taskTitle).not.toBe("MARKER_42");
    expect(body.error).toBeTruthy();
    expect(
      (globalThis as Record<string, unknown>).__LINDA_FRONTMATTER_EXECUTED__
    ).toBeUndefined();
  });

  it("rejects ---javascript and uppercase/whitespace fence variants with 422", async () => {
    for (const fence of ["---javascript", "---  JS ", "---JAVASCRIPT"]) {
      mockCreateProviderFromSession.mockReturnValue({
        readFile: vi.fn().mockResolvedValue({
          content: `${fence}\n{ taskTitle: "MARKER_" + (40 + 2) }\n---\nBody`,
          sha: "abc123",
        }),
      });

      const req = new Request(
        "http://localhost/api/outputs?path=outputs/test-marker.md"
      );
      const res = await GET(req);
      expect(res.status).toBe(422);
    }
  });
});

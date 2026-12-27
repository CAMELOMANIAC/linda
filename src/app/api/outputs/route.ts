import { NextResponse } from "next/server";
import {
  parseOutputFrontmatter,
  UnsafeFrontmatterError,
} from "@/lib/output-frontmatter";
import { createProviderFromSession } from "@/lib/providers/factory";
import type { OutputDocument } from "@/lib/schemas";
import { getSession } from "@/lib/session";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !session.repo) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const filePath = url.searchParams.get("path") || "";

  if (
    !filePath.startsWith("outputs/") ||
    filePath.includes("..") ||
    !filePath.endsWith(".md")
  ) {
    return NextResponse.json(
      { error: "유효하지 않은 결과물 경로입니다." },
      { status: 400 }
    );
  }

  try {
    const provider = createProviderFromSession(session);
    const file = await provider.readFile(session.repo, filePath);
    if (!file) {
      return NextResponse.json(
        { error: "결과물 파일을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const { frontmatter, content } = parseOutputFrontmatter(file.content);
    const doc: OutputDocument = {
      path: filePath,
      frontmatter,
      content,
    };
    return NextResponse.json(doc);
  } catch (err) {
    if (err instanceof UnsafeFrontmatterError) {
      return NextResponse.json(
        { error: "허용되지 않는 frontmatter 형식입니다." },
        { status: 422 }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "결과물 로드 실패" },
      { status: 500 }
    );
  }
}

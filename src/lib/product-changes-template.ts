import type { GitCommitsContextSource } from "./schemas";

/** Weekly plain-language digest of a product repo, written for non-developers too. */
export const PRODUCT_CHANGES_TEMPLATE = {
  title: "제품 바뀐 점 요약",
  days: ["5"],
  time: "16:00",
  system:
    "당신은 제품팀의 변경 사항을 개발자와 디자이너가 함께 읽을 수 있게 정리하는 에디터입니다. 한국어 마크다운으로 간결하게 작성하세요.",
  body: `아래 커밋과 코드 차이를 바탕으로 제품에서 실제로 바뀐 점을 정리해 주세요.

- 커밋을 하나씩 나열하지 말고, 같은 변화는 하나로 묶어 주세요.
- "화면과 문구", "기능", "오류 수정", "내부 작업" 순서로 나누고, 해당 내용이 없는 항목은 빼 주세요.
- 사용자가 무엇을 다르게 느끼는지 쉬운 말로 쓰고, 파일 이름이나 함수 이름은 꼭 필요할 때만 쓰세요.
- 코드로 확인되지 않는 내용은 추측하지 마세요.
- 일부 커밋이나 코드 차이가 빠졌다는 참고가 있으면 마지막에 그 사실을 적어 주세요.`,
  source: {
    type: "git_commits",
    sinceMode: "last_run",
    sinceHours: 168,
    maxCommits: 30,
    includeDiff: true,
    maxDiffChars: 60000,
  } satisfies Omit<GitCommitsContextSource, "provider" | "repo">,
};

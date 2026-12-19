import assert from "node:assert/strict";
import { test } from "node:test";
import { renderMarkdown } from "../src/shared/lib/markdown";

const alignedTable = `
| 이름 | 상태 | 건수 | 기타 |
| :--- | :---: | ---: | --- |
| 회고 | 완료 | 12 | 메모 |
`;

test("GFM tables preserve cell alignment after sanitization", async () => {
  for (const markdown of [
    alignedTable,
    alignedTable + "\n```js\nconst n = 1;\n```\n",
  ]) {
    const html = await renderMarkdown(markdown);

    assert.match(html, /<div class="markdown-table-scroll"><table>/);
    assert.match(html, /<\/table><\/div>/);

    for (const tag of ["th", "td"]) {
      const alignments = [
        ...html.matchAll(new RegExp(`<${tag}(?: align="([^"]+)")?>`, "g")),
      ].map((match) => match[1]);

      assert.deepEqual(alignments, ["left", "center", "right", undefined]);
    }
  }
});

test("each GFM table gets its own scroll wrapper", async () => {
  const html = await renderMarkdown(alignedTable + "\n본문\n" + alignedTable);

  assert.equal(
    [...html.matchAll(/<div class="markdown-table-scroll"><table>/g)].length,
    2,
  );
  assert.match(html, /<\/table><\/div>\s*<p>본문<\/p>/);
});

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

test("preview source lines survive tables and highlighted code without changing public output", async () => {
  const markdown = [
    "# A",
    "",
    "![image](/example.png)",
    "",
    "A paragraph",
    "",
    "| heading |",
    "| --- |",
    "| value |",
    "",
    "```js",
    "const n = 1;",
    "```",
    "",
    "## B",
  ].join("\n");
  const html = await renderMarkdown(markdown, { includeSourceLines: true });
  assert.match(html, /<h1[^>]*data-source-line="1"/);
  assert.match(html, /<p data-source-line="3">/);
  assert.match(html, /<p data-source-line="5">/);
  assert.match(
    html,
    /<div class="markdown-table-scroll" data-source-line="7">/,
  );
  assert.match(html, /<pre[^>]*data-source-line="11"/);
  assert.match(html, /<h2[^>]*data-source-line="15"/);
  assert.doesNotMatch(await renderMarkdown(markdown), /data-source-line/);
  assert.match(
    await renderMarkdown("no headings\n\nsecond paragraph", {
      includeSourceLines: true,
    }),
    /<p data-source-line="3">/,
  );
});

test("concurrent preview renders own their source-line metadata", async () => {
  const options = Object.freeze({ includeSourceLines: true });
  const [first, second] = await Promise.all([
    renderMarkdown("# First\n\n```js\nconst a = 1;\n```", options),
    renderMarkdown("\n\n# Second\n\nParagraph", options),
  ]);
  assert.match(first, /<h1[^>]*data-source-line="1"/);
  assert.match(first, /<pre[^>]*data-source-line="3"/);
  assert.match(second, /<h1[^>]*data-source-line="3"/);
  assert.match(second, /<p data-source-line="5">/);
});

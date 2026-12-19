import type { Meta, StoryObj } from "@storybook/react";
import { expect, waitFor } from "storybook/test";
import { PostContent } from "@features/post-detail";
import { MarkdownPreview } from "@features/post-editor";

const MARKDOWN = `
| 이름 | 상태 | 건수 |
| :--- | :---: | ---: |
| 회고 | 완료 | 12 |
| 개발 | 작성 중 | 3 |

| URL | 코드 | 설명 | 상태 |
| --- | --- | --- | --- |
| <https://example.com/${"long-path-".repeat(25)}> | \` ${"longIdentifier".repeat(12)} \` | 테스트 | 완료 |
`;

interface TableStoryArgs {
  width: number;
}

const meta: Meta<TableStoryArgs> = {
  title: "Features/MarkdownTables",
  args: { width: 800 },
  loaders: [async () => ({ post: await PostContent({ contentMd: MARKDOWN }) })],
  render: ({ width }, { loaded }) => (
    <div className="mx-auto w-full" style={{ maxWidth: width }}>
      <section data-testid="preview">
        <MarkdownPreview value={MARKDOWN} showHeader={false} />
      </section>
      <section data-testid="public">{loaded.post}</section>
    </div>
  ),
};

export default meta;
type Story = StoryObj<TableStoryArgs>;

const verifyTables: NonNullable<Story["play"]> = async ({ canvasElement }) => {
  for (const surface of ["preview", "public"]) {
    const content = canvasElement.querySelector<HTMLElement>(
      `[data-testid="${surface}"] .markdown-content`,
    )!;

    await waitFor(() => {
      expect(content.querySelectorAll("table")).toHaveLength(2);
    });

    const [shortTable, wideTable] = content.querySelectorAll("table");
    const shortWrapper = shortTable.parentElement!;
    const wideWrapper = wideTable.parentElement!;

    expect(shortWrapper).toHaveClass("markdown-table-scroll");
    expect(wideWrapper).toHaveClass("markdown-table-scroll");

    for (const row of shortTable.rows) {
      const lastCell = row.cells[row.cells.length - 1];

      expect(
        Math.abs(
          lastCell.getBoundingClientRect().right -
            shortTable.getBoundingClientRect().right,
        ),
      ).toBeLessThanOrEqual(2);
      expect(
        Array.from(row.cells, (cell) => getComputedStyle(cell).textAlign),
      ).toEqual(["left", "center", "right"]);
    }

    expect(
      Math.abs(shortTable.offsetWidth - shortWrapper.clientWidth),
    ).toBeLessThanOrEqual(2);
    expect(wideWrapper.scrollWidth).toBeGreaterThan(wideWrapper.clientWidth);
    wideWrapper.scrollLeft = 100;
    expect(wideWrapper.scrollLeft).toBeGreaterThan(0);
    expect(content.scrollWidth).toBeLessThanOrEqual(content.clientWidth + 1);
    wideWrapper.scrollLeft = 0;
  }
};

export const Desktop: Story = { play: verifyTables };

export const Mobile: Story = {
  args: { width: 360 },
  play: verifyTables,
};

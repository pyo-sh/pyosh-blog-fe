import type { Meta, StoryObj } from "@storybook/react";
import { expect } from "storybook/test";
import {
  OverviewCategoryTree,
  SidebarCategoryTree,
} from "@features/category-tree";
import type { Category } from "@entities/category";
import { mockCategories } from "../mocks/data/categories";

interface CategoryTreeStoryArgs {
  categories: Category[];
  initialExpandedSlugs?: string[];
}

const meta: Meta<CategoryTreeStoryArgs> = {
  title: "Features/Public/CategoryTree",
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <div className="mx-auto flex min-h-screen w-full max-w-[38rem] items-start bg-background-1 px-4 py-8 md:px-6">
        <div className="w-full">
          <Story />
        </div>
      </div>
    ),
  ],
  args: {
    categories: mockCategories,
  },
};

export default meta;
type Story = StoryObj<CategoryTreeStoryArgs>;

export const Sidebar: Story = {
  render: (args) => <SidebarCategoryTree {...args} />,
  args: {
    initialExpandedSlugs: ["dev", "frontend"],
  },
};

export const Overview: Story = {
  render: (args) => <OverviewCategoryTree categories={args.categories} />,
};

const postCountCases = [
  {
    name: "공개 글 3개",
    slug: "published-positive",
    publishedPostCount: 3,
    totalPostCount: 5,
    expectedCount: 3,
  },
  {
    name: "공개 글 0개",
    slug: "published-zero",
    publishedPostCount: 0,
    totalPostCount: 3,
    expectedCount: null,
  },
  {
    name: "전체 글 3개",
    slug: "total-positive",
    totalPostCount: 3,
    expectedCount: 3,
  },
  {
    name: "전체 글 0개",
    slug: "total-zero",
    totalPostCount: 0,
    expectedCount: null,
  },
  { name: "집계 없음", slug: "missing-count", expectedCount: null },
];

const postCountCategories: Category[] = postCountCases.map(
  ({ expectedCount: _expectedCount, ...category }, index) => ({
    id: index + 1,
    parentId: null,
    sortOrder: index + 1,
    isVisible: true,
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
    ...category,
  }),
);

const verifyPostCounts: NonNullable<Story["play"]> = async ({
  canvasElement,
}) => {
  for (const { name, slug, expectedCount } of postCountCases) {
    const link = canvasElement.querySelector(`a[href="/categories/${slug}"]`);

    await expect(link).not.toBeNull();
    await expect(link?.children).toHaveLength(expectedCount === null ? 1 : 2);
    await expect(link?.firstElementChild).toHaveTextContent(name);
    if (expectedCount !== null) {
      await expect(link?.lastElementChild?.textContent).toBe(
        String(expectedCount),
      );
    } else {
      await expect(link?.textContent).toBe(name);
    }
  }
};

export const SidebarPostCounts: Story = {
  render: Sidebar.render,
  args: { categories: postCountCategories },
  play: verifyPostCounts,
};

export const OverviewPostCounts: Story = {
  render: Overview.render,
  args: { categories: postCountCategories },
  play: verifyPostCounts,
};

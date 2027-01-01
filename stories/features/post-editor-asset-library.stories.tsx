import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { http, HttpResponse } from "msw";
import ManageAssetsPage from "@app/manage/assets/page";
import { PostEditorScreen } from "@app/manage/posts/post-editor-screen";
import { createAssetGalleryHandlers } from "../mocks/asset-gallery-handlers";
import { mockCategories } from "../mocks/data/categories";
import { mockTags } from "../mocks/data/tags";
import { postCreateHandlers } from "../mocks/post-create-handlers";

const editorProps = {
  mode: "create" as const,
  initialValues: {
    title: "여행 기록",
    contentMd: "아침에 도착했습니다.\n\n저녁까지 걸었습니다.",
    categoryId: 1,
  },
};

function galleryHandlers(
  options?: Parameters<typeof createAssetGalleryHandlers>[0],
) {
  return [
    ...createAssetGalleryHandlers(options),
    http.get("*/auth/csrf-token", () =>
      HttpResponse.json({ token: "storybook-csrf-token" }),
    ),
    http.get("*/categories", () =>
      HttpResponse.json({ categories: mockCategories }),
    ),
    http.get("*/tags", () => HttpResponse.json({ tags: mockTags })),
    ...postCreateHandlers,
  ];
}

function LinkedManagement() {
  const [showManagement, setShowManagement] = useState(false);
  return (
    <>
      <button
        type="button"
        className="m-4 rounded-lg border border-border-3 px-3 py-2 text-sm"
        onClick={() => setShowManagement((current) => !current)}
      >
        {showManagement ? "글 작성 화면 보기" : "에셋 관리 화면 보기"}
      </button>
      <div hidden={showManagement}>
        <PostEditorScreen {...editorProps} />
      </div>
      <div hidden={!showManagement}>
        <ManageAssetsPage />
      </div>
    </>
  );
}

const meta: Meta<typeof PostEditorScreen> = {
  title: "Features/PostEditor/Asset Library",
  component: PostEditorScreen,
  args: editorProps,
  parameters: {
    layout: "fullscreen",
    nextjs: { navigation: { pathname: "/manage/posts/new" } },
    msw: { handlers: galleryHandlers() },
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

const openGallery: NonNullable<Story["play"]> = async ({
  canvas,
  userEvent,
}) => {
  await userEvent.click(canvas.getByRole("button", { name: /^이미지 삽입$/ }));
};

export const Browse: Story = {
  parameters: { msw: { handlers: galleryHandlers({ searchDelayMs: 1000 }) } },
  play: openGallery,
};

export const Retry: Story = {
  parameters: { msw: { handlers: galleryHandlers({ mode: "fail-once" }) } },
  play: openGallery,
};

export const SharedManagement: Story = {
  render: () => <LinkedManagement />,
};

export const Mobile: Story = {
  globals: { viewport: { value: "mobile", isRotated: false } },
  parameters: { msw: { handlers: galleryHandlers({ assetCount: 216 }) } },
  play: openGallery,
};

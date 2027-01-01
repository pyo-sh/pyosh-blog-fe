import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { http, HttpResponse } from "msw";
import { EditorAssetGallery } from "@features/asset-uploader";
import { createAssetGalleryHandlers } from "../../mocks/asset-gallery-handlers";
import {
  PostForm,
  mapPostToFormValues,
  type PostFormValues,
} from "@features/post-editor";

const meta: Meta<typeof PostForm> = {
  title: "Widgets/Manage/PostEditor",
  component: PostForm,
  parameters: {
    layout: "padded",
    msw: { handlers: createAssetGalleryHandlers() },
  },
  args: {
    ImageGallery: EditorAssetGallery,
  },
};

export default meta;
type Story = StoryObj<typeof PostForm>;

export const Create: Story = {
  args: {
    mode: "create",
  },
};

export const Edit: Story = {
  args: {
    mode: "edit",
    postId: 1,
    initialValues: {
      title: "Next.js App Router 완전 가이드",
      contentMd:
        "# Next.js App Router\n\nApp Router는 React Server Components를 기반으로 합니다.",
      categoryId: 1,
      visibility: "public",
      searchIndexable: true,
      status: "published",
    },
  },
};

export const Error: Story = {
  args: {
    mode: "create",
  },
  parameters: {
    msw: {
      handlers: [
        http.get("/categories", () => {
          return new HttpResponse(null, { status: 500 });
        }),
      ],
    },
  },
};

export const DarkMode: Story = {
  args: {
    mode: "create",
  },
  parameters: {
    themes: { themeOverride: "dark" },
  },
};

const scrollSyncContent = [
  "# A",
  "![portrait](/scroll-sync-test/portrait.svg)",
  "## B",
  "![landscape 1](/scroll-sync-test/landscape-1.svg)",
  "![landscape 2](/scroll-sync-test/landscape-2.svg)",
  "## C",
  "Wrapped text ".repeat(40),
  ...Array.from({ length: 100 }, (_, index) => `Paragraph ${index + 1}`),
].join("\n\n");

export const ScrollSync: Story = {
  decorators: [
    (Story) => (
      <div style={{ height: "calc(100vh - 32px)" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    mode: "create",
    initialValues: { title: "Scroll sync", contentMd: scrollSyncContent },
  },
};

function AttachmentHydrationHarness() {
  const [initialValues, setInitialValues] = useState<Partial<PostFormValues>>({
    title: "Thumbnail hydration",
    categoryId: 1,
  });
  const [savedThumbnail, setSavedThumbnail] = useState("");
  return (
    <>
      <button
        onClick={() =>
          setInitialValues((current) => ({
            ...current,
            thumbnailUrl: "/uploads/refreshed-B.png",
          }))
        }
      >
        서버 썸네일 B 반영
      </button>
      <button
        onClick={() =>
          setInitialValues((current) => ({
            ...current,
            contentMd: "![legacy](pending-upload:)",
          }))
        }
      >
        서버 본문 placeholder 반영
      </button>
      <button
        onClick={() =>
          setInitialValues((current) => ({
            ...current,
            contentMd:
              'before\r\n\r\n![crlf](/uploads/detached-body-0.png "title")\r\n\r\nafter',
          }))
        }
      >
        서버 CRLF 본문 반영
      </button>
      <output data-testid="saved-thumbnail">{savedThumbnail}</output>
      <PostForm
        ImageGallery={EditorAssetGallery}
        initialValues={initialValues}
        onSuccess={(post) => {
          setInitialValues(mapPostToFormValues(post));
          setSavedThumbnail(post.thumbnailUrl ?? "");
        }}
      />
    </>
  );
}

/** Keeps the same form mounted after save to exercise refreshed initialValues. */
export const AttachmentHydration: Story = {
  parameters: { msw: { handlers: [] } },
  render: () => <AttachmentHydrationHarness />,
};

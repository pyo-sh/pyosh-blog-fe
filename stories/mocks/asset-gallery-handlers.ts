import { delay, http, HttpResponse } from "msw";
import type {
  Asset,
  AssetCategory,
  AssetUploadMetadata,
  UpdateAssetBody,
} from "@entities/asset";

const timestamp = "2026-04-02T09:00:00.000Z";
const initialCategories: AssetCategory[] = [
  { id: 1, key: "default", name: "기본", isProtected: true },
  { id: 2, key: "uncategorized", name: "미분류", isProtected: true },
  { id: 3, key: null, name: "작업 사진", isProtected: false },
  { id: 4, key: null, name: "보관함", isProtected: false },
  { id: 5, key: "thumbnail", name: "썸네일", isProtected: true },
].map((category, sortOrder) => ({
  ...category,
  sortOrder,
  createdAt: timestamp,
  updatedAt: timestamp,
}));

const scenes = [
  { name: "아침 바다", colors: ["#f5ce9b", "#95bcb8", "#2b6572"] },
  { name: "숲길", colors: ["#ddd9a0", "#7d9877", "#3a5d50"] },
  { name: "저녁 산책", colors: ["#f5b39d", "#ae788f", "#484867"] },
  { name: "해 질 녘", colors: ["#f7d5ad", "#cf977f", "#875268"] },
];

const noContent = () => new HttpResponse(null, { status: 204 });
const notFound = () => new HttpResponse(null, { status: 404 });

export function createAssetGalleryHandlers({
  mode = "default",
  assetCount = 24,
  searchDelayMs = 0,
}: {
  mode?: "default" | "empty" | "error" | "fail-once";
  assetCount?: number;
  searchDelayMs?: number;
} = {}) {
  let categories = [...initialCategories];
  let nextCategoryId = 6;
  let nextAssetId = assetCount + 1;
  let failOnce = mode === "fail-once";
  let holdTemporaryUpload = false;
  let releaseTemporaryUpload: (() => void) | undefined;
  let assets: Asset[] =
    mode === "empty"
      ? []
      : Array.from({ length: assetCount }, (_, index) => {
          const sequence = String(index + 1).padStart(2, "0");

          return {
            id: index + 1,
            url: `/uploads/gallery-${sequence}.png`,
            displayName: `${scenes[index % scenes.length].name} ${sequence}`,
            category: index < 18 ? categories[0] : categories[2],
            mimeType: "image/png",
            sizeBytes: 102400 + index * 4200,
            width: 800,
            height: 600,
            createdAt: timestamp,
          };
        });

  function assignCategory(asset: Asset, categoryId?: number) {
    return (
      categories.find((category) => category.id === categoryId) ??
      asset.category
    );
  }

  return [
    http.get("*/assets", async ({ request }) => {
      if (mode === "error" || failOnce) {
        failOnce = false;

        return HttpResponse.json(
          { statusCode: 500, message: "에셋 목록을 불러오지 못했습니다." },
          { status: 500 },
        );
      }

      const params = new URL(request.url).searchParams;
      const page = Number(params.get("page") ?? 1);
      const limit = Number(params.get("limit") ?? 18);
      const categoryId = Number(params.get("categoryId"));
      const search = (params.get("q") ?? "").toLowerCase();
      if (search && searchDelayMs > 0) await delay(searchDelayMs);
      const matching = assets.filter(
        (asset) =>
          (!categoryId || asset.category.id === categoryId) &&
          [asset.displayName, asset.url.split("/").at(-1)].some((value) =>
            value?.toLowerCase().includes(search),
          ),
      );

      return HttpResponse.json({
        data: matching.slice((page - 1) * limit, page * limit),
        meta: {
          total: matching.length,
          page,
          limit,
          totalPages: Math.ceil(matching.length / limit),
        },
      });
    }),
    http.get("*/uploads/:filename", ({ params }) => {
      const index = assets.findIndex(
        (asset) => asset.url === `/uploads/${params.filename}`,
      );
      const [sky, ground, foreground] =
        scenes[Math.max(index, 0) % scenes.length].colors;
      const landscape = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><path fill="${sky}" d="M0 0h800v600H0z"/><circle cx="572" cy="183" r="67" fill="#fff0d5"/><path fill="${ground}" d="M0 440 293 196l229 239 135-168L800 423v177H0z"/><path fill="${foreground}" d="M0 470q170-103 398 16t402-54v168H0z"/></svg>`;

      return new HttpResponse(landscape, {
        headers: { "Content-Type": "image/svg+xml" },
      });
    }),
    http.get("*/assets/categories", () =>
      HttpResponse.json({ data: categories }),
    ),
    http.post("*/assets/categories", async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      const category: AssetCategory = {
        id: nextCategoryId++,
        key: null,
        name,
        sortOrder: categories.length,
        isProtected: false,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      categories = [...categories, category];

      return HttpResponse.json(category, { status: 201 });
    }),
    http.patch("*/assets/categories/:id", async ({ request, params }) => {
      const previous = categories.find((item) => item.id === Number(params.id));
      if (!previous) return notFound();

      const body = (await request.json()) as Pick<
        AssetCategory,
        "name" | "sortOrder"
      >;
      const category = { ...previous, ...body };
      categories = categories.map((item) =>
        item.id === category.id ? category : item,
      );
      assets = assets.map((asset) =>
        asset.category.id === category.id ? { ...asset, category } : asset,
      );

      return HttpResponse.json(category);
    }),
    http.delete("*/assets/categories/:id", ({ params }) => {
      const category = categories.find((item) => item.id === Number(params.id));
      if (!category || category.isProtected) return notFound();

      const uncategorized = categories[1];
      categories = categories.filter((item) => item.id !== category.id);
      assets = assets.map((asset) =>
        asset.category.id === category.id
          ? { ...asset, category: uncategorized }
          : asset,
      );

      return noContent();
    }),
    http.post("*/assets/upload", async ({ request }) => {
      const form = await request.formData();
      const metadata: AssetUploadMetadata[] = JSON.parse(
        String(form.get("metadata") ?? "[]"),
      );
      const uploaded = (form.getAll("files") as File[]).map(
        (file, index): Asset => ({
          id: nextAssetId++,
          url: `/uploads/${encodeURIComponent(file.name)}`,
          displayName: metadata[index]?.displayName ?? null,
          category:
            categories.find(
              (category) => category.id === metadata[index]?.categoryId,
            ) ?? categories[0],
          mimeType: file.type,
          sizeBytes: file.size,
          createdAt: timestamp,
        }),
      );
      await delay(400);
      assets = [...uploaded, ...assets];

      return HttpResponse.json({ assets: uploaded }, { status: 201 });
    }),
    http.post("*/assets/upload/temporary", async ({ request }) => {
      const form = await request.formData();
      const file = form.get("files") as File;
      const [metadata] = JSON.parse(String(form.get("metadata")));
      if (holdTemporaryUpload) {
        holdTemporaryUpload = false;
        await new Promise<void>((resolve) => {
          releaseTemporaryUpload = resolve;
        });
      }

      return HttpResponse.json(
        {
          assets: [
            {
              id: nextAssetId++,
              url: `/uploads/${encodeURIComponent(file.name)}`,
              displayName: metadata.displayName ?? null,
              category: categories[0],
              mimeType: file.type,
              sizeBytes: file.size,
              attachmentId: metadata.attachmentId,
              retentionStatus: "temporary",
              expiresAt: new Date(
                Date.now() + 72 * 60 * 60 * 1000,
              ).toISOString(),
            },
          ],
        },
        { status: 201 },
      );
    }),
    http.post("*/__storybook/hold-upload", () => {
      holdTemporaryUpload = true;

      return noContent();
    }),
    http.post("*/__storybook/release-upload", () => {
      if (!releaseTemporaryUpload) return notFound();
      releaseTemporaryUpload();
      releaseTemporaryUpload = undefined;

      return noContent();
    }),
    http.patch("*/assets/bulk/category", async ({ request }) => {
      const { ids, categoryId } = (await request.json()) as {
        ids: number[];
        categoryId: number;
      };
      assets = assets.map((asset) =>
        ids.includes(asset.id)
          ? { ...asset, category: assignCategory(asset, categoryId) }
          : asset,
      );

      return noContent();
    }),
    http.patch("*/assets/:id", async ({ request, params }) => {
      const previous = assets.find((asset) => asset.id === Number(params.id));
      if (!previous) return notFound();

      const { displayName, categoryId } =
        (await request.json()) as UpdateAssetBody;
      const asset = {
        ...previous,
        displayName:
          displayName === undefined ? previous.displayName : displayName,
        category: assignCategory(previous, categoryId),
      };
      assets = assets.map((entry) => (entry.id === asset.id ? asset : entry));

      return HttpResponse.json(asset);
    }),
    http.delete("*/assets/bulk", async ({ request }) => {
      const { ids } = (await request.json()) as { ids: number[] };
      assets = assets.filter((asset) => !ids.includes(asset.id));

      return noContent();
    }),
    http.delete("*/assets/:id", ({ params }) => {
      assets = assets.filter((asset) => asset.id !== Number(params.id));

      return noContent();
    }),
  ];
}

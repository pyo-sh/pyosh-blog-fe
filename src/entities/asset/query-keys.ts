export interface AdminAssetListKeyParams {
  page?: number;
  limit?: number;
  categoryId?: number | null;
  q?: string;
}

function normalizeAdminAssetListParams(params: AdminAssetListKeyParams = {}) {
  return {
    page: params.page,
    limit: params.limit,
    categoryId: params.categoryId ?? null,
    q: params.q?.trim() || undefined,
  };
}

const adminAssetsKey = ["admin", "assets"] as const;
const adminAssetListsKey = [...adminAssetsKey, "list"] as const;

export const adminAssetKeys = {
  all: () => adminAssetsKey,
  lists: () => adminAssetListsKey,
  list: (params: AdminAssetListKeyParams = {}) =>
    [...adminAssetListsKey, normalizeAdminAssetListParams(params)] as const,
  categories: () => [...adminAssetKeys.all(), "categories"] as const,
};

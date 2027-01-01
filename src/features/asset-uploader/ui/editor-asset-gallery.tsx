"use client";

import { AssetUploader } from "./asset-uploader";
import type { Asset } from "@entities/asset";

export interface EditorAssetGalleryProps {
  isOpen: boolean;
  onClose: () => void;
  onRestoreFocus?: () => void;
  onInsertAsset: (asset: Asset) => void;
  onSelectLocalFiles: (files: FileList | File[]) => void;
}

export function EditorAssetGallery(props: EditorAssetGalleryProps) {
  return <AssetUploader editor={props} />;
}

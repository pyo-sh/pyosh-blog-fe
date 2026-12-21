import { PUBLIC_API_URL } from "../config/public-api-url";

export function normalizeAssetUrl(url: string): string {
  const trimmedUrl = url.trim();

  if (!trimmedUrl) {
    return trimmedUrl;
  }

  if (!trimmedUrl.startsWith("/uploads/")) {
    return trimmedUrl;
  }

  if (!PUBLIC_API_URL) {
    return trimmedUrl;
  }

  return `${PUBLIC_API_URL}${trimmedUrl}`;
}

export function normalizeOptionalAssetUrl(url: string | null): string | null {
  if (!url) {
    return url;
  }

  return normalizeAssetUrl(url);
}

export function toCanonicalAssetUrl(url: string): string {
  const trimmedUrl = url.trim();

  if (!trimmedUrl || !PUBLIC_API_URL) {
    return trimmedUrl;
  }

  if (PUBLIC_API_URL.startsWith("/")) {
    return trimmedUrl.startsWith(`${PUBLIC_API_URL}/uploads/`)
      ? trimmedUrl.slice(PUBLIC_API_URL.length)
      : trimmedUrl;
  }

  try {
    const absoluteUrl = new URL(trimmedUrl);
    const apiUrl = new URL(PUBLIC_API_URL);
    const basePath = apiUrl.pathname.replace(/\/+$/, "");

    if (
      absoluteUrl.origin === apiUrl.origin &&
      absoluteUrl.pathname.startsWith(`${basePath}/uploads/`)
    ) {
      return `${absoluteUrl.pathname.slice(basePath.length)}${absoluteUrl.search}${absoluteUrl.hash}`;
    }
  } catch {
    return trimmedUrl;
  }

  return trimmedUrl;
}

export function isManagedAssetUrl(url: string): boolean {
  return toCanonicalAssetUrl(url).startsWith("/uploads/");
}

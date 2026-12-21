import { PUBLIC_API_URL } from "./public-api-url";

// Server-side requests need an absolute URL even with a browser-facing proxy.
export const INTERNAL_API_URL = (
  process.env.API_URL ??
  (/^https?:\/\//i.test(PUBLIC_API_URL)
    ? PUBLIC_API_URL
    : "http://localhost:5500")
)
  .trim()
  .replace(/\/+$/, "");

export const PUBLIC_API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5500"
)
  .trim()
  .replace(/\/+$/, "");

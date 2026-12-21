import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cases = [
  { name: "unset", configured: undefined, expected: "http://localhost:5500" },
  { name: "empty", configured: "", expected: "" },
  { name: "root", configured: "/", expected: "" },
  {
    name: "separate origin",
    configured: "https://api.example.test",
    expected: "https://api.example.test",
  },
  {
    name: "trailing slashes",
    configured: " https://api.example.test/// ",
    expected: "https://api.example.test",
  },
  { name: "relative proxy", configured: "/api/", expected: "/api" },
  {
    name: "absolute proxy",
    configured: "https://api.example.test/api/",
    expected: "https://api.example.test/api",
  },
];

for (const { name, configured, expected } of cases) {
  test(name, () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      API_URL: "http://internal.test:5500/",
    };
    if (configured === undefined) {
      delete env.NEXT_PUBLIC_API_URL;
    } else {
      env.NEXT_PUBLIC_API_URL = configured;
    }
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./asset-url-case.ts", import.meta.url)),
        expected,
      ],
      { env, stdio: "pipe" },
    );
  });
}

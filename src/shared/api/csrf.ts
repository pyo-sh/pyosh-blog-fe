import { clientFetch } from "./client";
import { registerClientSessionCleanup } from "./session-cleanup";

let tokenPromise: Promise<string> | null = null;

export async function getCsrfToken(): Promise<string> {
  if (!tokenPromise) {
    const signal = AbortSignal.timeout(15_000);
    const request = clientFetch<{ token: string }>("/auth/csrf-token", {
      signal,
    })
      .then((res) => res.token)
      .catch((err) => {
        if (tokenPromise === request) tokenPromise = null;
        if (signal.aborted)
          throw new Error(
            "보안 토큰 요청 시간이 초과됐습니다. 다시 시도하세요.",
          );
        throw err;
      });
    tokenPromise = request;
  }

  return tokenPromise;
}

export function clearCsrfToken(): void {
  tokenPromise = null;
}

registerClientSessionCleanup(clearCsrfToken);

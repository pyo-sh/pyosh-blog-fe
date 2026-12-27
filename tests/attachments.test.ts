import assert from "node:assert/strict";
import { test } from "node:test";
import { File } from "node:buffer";
import { EditorState } from "@codemirror/state";
import { ApiResponseError } from "../src/shared/api/types";
import {
  AttachmentQueue,
  getPendingImageIds,
  resolvedImageChanges,
  resolvePreviewContent,
  unresolvedImageIds,
} from "../src/features/post-editor/lib/image-handler";
import {
  imageDestinations,
  replaceDestinations,
} from "../src/features/post-editor/lib/image-destinations";
import type { TemporaryAsset } from "../src/entities/asset/model";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const file = (name = "image.png") =>
  new File(["png"], name, { type: "image/png" }) as unknown as globalThis.File;
function asset(id: string): TemporaryAsset {
  return {
    id: 1,
    attachmentId: id,
    url: `/uploads/${id}.png`,
    retentionStatus: "temporary",
    expiresAt: "2030-01-01T00:00:00Z",
    displayName: null,
    category: {
      id: 1,
      key: "default",
      name: "default",
      sortOrder: 0,
      isProtected: true,
      createdAt: "",
      updatedAt: "",
    },
    mimeType: "image/png",
    sizeBytes: 3,
  };
}

test("only semantic image destination tokens change; BOM/CRLF, title, nested/escaped alt, reference, code and prose survive", async () => {
  const queue = new AttachmentQueue(async (_, id) => asset(id));
  const image = queue.add(file());
  await tick();
  const token = `pending-upload:${image.id}`;
  const source = `\uFEFFbefore 😀\r\n![a [b] \\] ${token}](<${token}> "${token}")\r\n![ref][A]\r\n\r\n[A]: ${token} 'title'\r\n\r\n${token}\r\n\`${token}\`\r\n\n\`\`\`md\n![code](${token})\n\`\`\`\n![old](/uploads/old.png)`;
  const changes = resolvedImageChanges(source, queue.getSnapshot());
  assert.equal(changes.length, 2);
  const next = replaceDestinations(source, changes);
  assert.equal(
    next,
    source
      .replace(`<${token}>`, `<${image.id ? asset(image.id).url : ""}>`)
      .replace(`[A]: ${token}`, `[A]: ${asset(image.id).url}`),
  );
  assert.deepEqual(
    imageDestinations(next).map((entry) => entry.url),
    [asset(image.id).url, asset(image.id).url, "/uploads/old.png"],
  );
  // CodeMirror maps the latest selection through a range change, without replacing the document.
  const state = EditorState.create({
    doc: source,
    extensions: EditorState.lineSeparator.of("\n"),
    selection: { anchor: source.length },
  });
  const transaction = state.update({ changes });
  assert.equal(transaction.state.doc.toString(), next);
  assert.equal(transaction.state.selection.main.head, next.length);
  queue.dispose();
});

test("entities/escapes and duplicate image references resolve; link/prose/code literals do not block", () => {
  const source =
    "![a](pending&#45;upload:abc) ![b](<pending-upload:abc>) [link](pending-upload:link) `![x](pending-upload:code)` pending-upload:text";
  assert.deepEqual(getPendingImageIds(source), ["abc", "abc"]);
  assert.deepEqual(unresolvedImageIds(source, new Map()), ["abc"]);
});

test("11 attachments start immediately with at most 3 active; out-of-order results preserve document order and release files", async () => {
  let active = 0,
    max = 0;
  const jobs: Array<{ id: string; finish: () => void }> = [];
  const queue = new AttachmentQueue(async (_, id) => {
    active++;
    max = Math.max(max, active);
    await new Promise<void>((resolve) => jobs.push({ id, finish: resolve }));
    active--;
    return asset(id);
  });
  const images = Array.from({ length: 11 }, (_, i) =>
    queue.add(file(`${i}.png`)),
  );
  await tick();
  assert.equal(jobs.length, 3);
  for (let done = 0; done < 11; done++) {
    jobs.pop()!.finish();
    await tick();
  }
  assert.equal(max, 3);
  const source = images
    .map((image) => `![${image.alt}](pending-upload:${image.id})`)
    .join("\n");
  assert.equal(
    replaceDestinations(
      source,
      resolvedImageChanges(source, queue.getSnapshot()),
    ),
    images.map((image) => `![${image.alt}](${asset(image.id).url})`).join("\n"),
  );
  for (const image of queue.getSnapshot().values()) {
    assert.equal(image.file, undefined);
    assert.equal(image.blobUrl, "");
  }
  queue.dispose();
});

test("7 files: retry only a failure with the same ID; completed URLs are reused", async () => {
  const calls = new Map<string, number>();
  const queue = new AttachmentQueue(async (file, id) => {
    calls.set(id, (calls.get(id) ?? 0) + 1);
    if (file.name === "3.png" && calls.get(id) === 1) throw new Error("500");
    return asset(id);
  });
  const images = Array.from({ length: 7 }, (_, i) =>
    queue.add(file(`${i}.png`)),
  );
  await tick();
  assert.equal(queue.getSnapshot().get(images[3].id)?.status, "error");
  queue.retry(images[3].id);
  images.filter((_, i) => i !== 3).forEach((image) => queue.retry(image.id));
  await tick();
  assert.deepEqual(
    images.map((image) => calls.get(image.id)),
    [1, 1, 1, 2, 1, 1, 1],
  );
  queue.dispose();
});

test("source retention survives an unfinished fence indefinitely; source deletion aborts and late completion cannot resurrect", async () => {
  let finish!: (value: TemporaryAsset) => void;
  let signal!: AbortSignal;
  const queue = new AttachmentQueue(async (_, id, options) => {
    signal = options.signal;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const image = queue.add(file());
  await tick();
  const source = `\`\`\`\n![image](pending-upload:${image.id})`;
  queue.reconcile(source, null);
  assert.equal(signal.aborted, false);
  assert.deepEqual(unresolvedImageIds(source, queue.getSnapshot()), [image.id]);
  queue.reconcile("deleted", null);
  assert.equal(signal.aborted, true);
  finish(asset(image.id));
  await tick();
  assert.equal(queue.getSnapshot().get(image.id)?.status, "canceled");
  assert.equal(resolvedImageChanges(source, queue.getSnapshot()).length, 0);
  queue.dispose();
});

test("successful URLs resolve undo-restored markers and preview; key conflicts require explicit reattachment", async () => {
  const queue = new AttachmentQueue(async (file, id) => {
    if (file.name === "conflict.png")
      throw new ApiResponseError({
        statusCode: 409,
        message: "conflict",
        code: "ASSET_UPLOAD_KEY_CONFLICT",
      });
    return asset(id);
  });
  const image = queue.add(file());
  const conflict = queue.add(file("conflict.png"));
  await tick();
  queue.reconcile("", null);
  const source = `![image](pending-upload:${image.id})`;
  assert.equal(
    resolvePreviewContent(source, queue.getSnapshot()),
    `![image](${asset(image.id).url})`,
  );
  assert.equal(queue.getSnapshot().get(conflict.id)?.requiresReselection, true);
  queue.retry(conflict.id);
  assert.equal(queue.getSnapshot().get(conflict.id)?.status, "canceled");
  queue.dispose();
});

test("structured save errors preserve item positions without message parsing", () => {
  const items = [
    {
      field: "contentMd" as const,
      url: "/uploads/expired.png",
      reason: "expired" as const,
      placeholderId: "id",
    },
  ];
  const error = new ApiResponseError({
    statusCode: 409,
    message: "different locale",
    code: "ASSET_REFERENCE_UNAVAILABLE",
    invalidReferences: items,
  });
  assert.equal(error.code, "ASSET_REFERENCE_UNAVAILABLE");
  assert.deepEqual(error.invalidReferences, items);
});

test("owned markers in alt/title/prose and completed code examples do not block save", async () => {
  const queue = new AttachmentQueue(async (_, id) => asset(id));
  const image = queue.add(file());
  await tick();
  const token = `pending-upload:${image.id}`;
  assert.deepEqual(
    unresolvedImageIds(
      `![${token}](/uploads/old.png "${token}") ${token}\n\n\`\`\`\n![example](${token})\n\`\`\``,
      queue.getSnapshot(),
    ),
    [],
  );
  queue.dispose();
});

test("temporary API sends one file, UUID metadata, credentials and CSRF; validates every success field and never falls back", async () => {
  const { uploadTemporaryAsset } = await import("../src/entities/asset/api");
  const { clearCsrfToken } = await import("../src/shared/api/csrf");
  const originalFetch = globalThis.fetch;
  const originalXHR = globalThis.XMLHttpRequest;
  const requests: Array<{
    url: string;
    form: FormData;
    credentials: boolean;
    csrf: string | undefined;
  }> = [];
  const id = crypto.randomUUID();
  let response: unknown = { assets: [asset(id)] };
  let status = 201;
  class XHR {
    upload = { onprogress: (_event: unknown) => {} };
    onload = () => {};
    onabort = () => {};
    status = status;
    statusText = "error";
    responseText = "";
    withCredentials = false;
    url = "";
    headers = new Map<string, string>();
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader(key: string, value: string) {
      this.headers.set(key, value);
    }
    abort() {
      this.onabort();
    }
    send(form: FormData) {
      requests.push({
        url: this.url,
        form,
        credentials: this.withCredentials,
        csrf: this.headers.get("x-csrf-token"),
      });
      this.responseText = JSON.stringify(response);
      queueMicrotask(() => this.onload());
    }
  }
  try {
    clearCsrfToken();
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ token: "csrf-test" }), { status: 200 });
    globalThis.XMLHttpRequest = XHR as unknown as typeof XMLHttpRequest;
    const options = {
      signal: new AbortController().signal,
      metadata: { displayName: "example", categoryId: 1 },
    };
    assert.equal(
      (await uploadTemporaryAsset(file(), id, options)).url,
      asset(id).url,
    );
    assert.equal(requests[0].form.getAll("files").length, 1);
    assert.deepEqual(JSON.parse(String(requests[0].form.get("metadata"))), [
      { displayName: "example", categoryId: 1, attachmentId: id },
    ]);
    assert.equal(requests[0].credentials, true);
    assert.equal(requests[0].csrf, "csrf-test");
    for (const bad of [
      { url: "" },
      { url: " " },
      { url: undefined },
      { url: "https://external.test/x.png" },
      { id: 0 },
      { attachmentId: crypto.randomUUID() },
      { retentionStatus: "uploading" },
      { expiresAt: undefined },
    ]) {
      response = { assets: [{ ...asset(id), ...bad }] };
      await assert.rejects(uploadTemporaryAsset(file(), id, options));
    }
    response = {
      assets: [{ ...asset(id), retentionStatus: "permanent", expiresAt: null }],
    };
    assert.equal(
      (await uploadTemporaryAsset(file(), id, options)).retentionStatus,
      "permanent",
    );
    for (status of [404, 500, 413]) {
      response = { statusCode: status, message: "failure" };
      await assert.rejects(
        uploadTemporaryAsset(file(), id, options),
        (error) =>
          error instanceof ApiResponseError && error.statusCode === status,
      );
    }
    assert.ok(
      requests.every((request) =>
        request.url.endsWith("/assets/upload/temporary"),
      ),
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      uploadTemporaryAsset(file(), id, { signal: controller.signal }),
      { name: "AbortError" },
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXHR;
    clearCsrfToken();
  }
});

test("in-progress reservation retries are bounded and retain the same key; expiry demands a new attachment", async () => {
  const calls: string[] = [];
  const queue = new AttachmentQueue(async (_, id) => {
    calls.push(id);
    throw new ApiResponseError({
      statusCode: 409,
      message: "busy",
      code: "ASSET_UPLOAD_IN_PROGRESS",
    });
  });
  const image = queue.add(file());
  await new Promise((resolve) => setTimeout(resolve, 3200));
  assert.equal(queue.getSnapshot().get(image.id)?.status, "error");
  assert.deepEqual(calls, Array(4).fill(image.id));
  queue.dispose();
  const expired = new AttachmentQueue(async () => {
    throw new ApiResponseError({
      statusCode: 409,
      message: "expired",
      code: "ASSET_UPLOAD_EXPIRED",
    });
  });
  const old = expired.add(file());
  await tick();
  assert.equal(expired.getSnapshot().get(old.id)?.requiresReselection, true);
  expired.retry(old.id);
  assert.equal(expired.getSnapshot().get(old.id)?.status, "error");
  const fresh = expired.add(file());
  assert.notEqual(fresh.id, old.id);
  expired.dispose();
});

for (const count of [5, 6]) {
  test(`${count} editor attachments have no total-file cap and each file has its own request`, async () => {
    const calls: string[] = [];
    const queue = new AttachmentQueue(async (_, id) => {
      calls.push(id);
      return asset(id);
    });
    const images = Array.from({ length: count }, () => queue.add(file()));
    await tick();
    assert.equal(calls.length, count);
    assert.equal(new Set(calls).size, count);
    assert.ok(
      images.every(
        (image) => queue.getSnapshot().get(image.id)?.status === "uploaded",
      ),
    );
    queue.dispose();
  });
}

test("category preparation is frozen for idempotent retries and cancellation prevents a delayed preparation from sending", async () => {
  let category = 2;
  const calls: number[] = [];
  const queue = new AttachmentQueue(
    async (_, id, options) => {
      calls.push(options.metadata!.categoryId!);
      if (calls.length === 1) throw new Error("network");
      return asset(id);
    },
    async () => category,
  );
  const image = queue.add(file(), "thumbnail");
  await tick();
  category = 99;
  queue.retry(image.id);
  await tick();
  assert.deepEqual(calls, [2, 2]);
  queue.dispose();
  let prepared!: (id: number) => void;
  let sent = false;
  const canceled = new AttachmentQueue(
    async (_, id) => {
      sent = true;
      return asset(id);
    },
    () =>
      new Promise((resolve) => {
        prepared = resolve;
      }),
  );
  const removed = canceled.add(file(), "thumbnail");
  await tick();
  canceled.remove(removed.id);
  prepared(2);
  await tick();
  assert.equal(sent, false);
  canceled.dispose();
});

test("incomplete-marker recovery touches only destination ranges, leaving literal copies intact", async () => {
  const { markerEditChanges, analyzeImageSource } =
    await import("../src/features/post-editor/lib/image-destinations");
  const id = crypto.randomUUID();
  const token = `pending-upload:${id}`;
  const literals = `prose ${token}\n\`${token}\`\n\n\`\`\`md\n![example](${token})\n\`\`\`\n\n![${token}](/uploads/old.png "${token}")\n\n`;
  const source = literals + `![unfinished](<${token}`;
  const analysis = analyzeImageSource(source);
  const edited = replaceDestinations(
    source,
    markerEditChanges(source, id, "pending-upload:replacement"),
  );
  assert.equal(edited, literals + "![unfinished](<pending-upload:replacement");
  assert.equal(
    replaceDestinations(source, markerEditChanges(source, id, "")),
    literals + "![unfinished](<",
  );
  // Status, preview, reconciliation and completion all reuse source-only syntax data.
  for (let i = 0; i < 30; i++) {
    getPendingImageIds(source);
    unresolvedImageIds(source, new Map());
    resolvedImageChanges(source, new Map());
    resolvePreviewContent(source, new Map());
    assert.equal(analyzeImageSource(source), analysis);
  }
  const fenced =
    literals + `\`\`\`\n![image](${token})\n${token} prose example`;
  assert.equal(
    replaceDestinations(fenced, markerEditChanges(fenced, id, "")),
    literals + `\`\`\`\n![image]()\n${token} prose example`,
  );
});

test("owned markers inside indented code are literal examples, not save blockers or recovery targets", async () => {
  const { markerEditChanges } =
    await import("../src/features/post-editor/lib/image-destinations");
  const queue = new AttachmentQueue(async (_, id) => asset(id));
  const image = queue.add(file());
  await tick();
  const source = `    ![code](pending-upload:${image.id})\n\n\t![code](pending-upload:${image.id})`;
  assert.deepEqual(unresolvedImageIds(source, queue.getSnapshot()), []);
  assert.deepEqual(markerEditChanges(source, image.id, ""), []);
  assert.equal(resolvePreviewContent(source, queue.getSnapshot()), source);
  queue.dispose();
});

test("cancel and retry during category preparation queues the intent until the canceled attempt releases its slot", async () => {
  let prepared!: (id: number) => void;
  let preparations = 0;
  const calls: string[] = [];
  const queue = new AttachmentQueue(
    async (_, id) => {
      calls.push(id);
      return asset(id);
    },
    () =>
      ++preparations === 1
        ? new Promise((resolve) => {
            prepared = resolve;
          })
        : Promise.resolve(2),
  );
  const image = queue.add(file(), "thumbnail");
  await tick();
  queue.cancel(image.id);
  queue.retry(image.id);
  assert.equal(queue.getSnapshot().get(image.id)?.status, "pending");
  prepared(2);
  await tick();
  assert.deepEqual(calls, [image.id]);
  assert.equal(queue.getSnapshot().get(image.id)?.status, "uploaded");
  queue.dispose();
});

test("escaped incomplete image examples and raw HTML blocks keep owned literal markers untouched", async () => {
  const { markerEditChanges } =
    await import("../src/features/post-editor/lib/image-destinations");
  const queue = new AttachmentQueue(async (_, id) => asset(id));
  const image = queue.add(file());
  await tick();
  const token = `pending-upload:${image.id}`;
  for (const source of [
    `\\![literal](${token}`,
    `<pre>\n![literal](${token})\n</pre>`,
  ]) {
    assert.deepEqual(unresolvedImageIds(source, queue.getSnapshot()), []);
    assert.deepEqual(markerEditChanges(source, image.id, ""), []);
  }
  queue.dispose();
});

test("reference image completion and removal preserve a shared ordinary link definition, raw alt and title", async () => {
  const { removeImageReferences, replaceImageReference } =
    await import("../src/features/post-editor/lib/image-destinations");
  const queue = new AttachmentQueue(async (_, id) => asset(id));
  const image = queue.add(file());
  await tick();
  const token = `pending-upload:${image.id}`;
  const source = `\uFEFF[download][asset]\r\n![a [b] \\]][asset]\r\n\r\n[asset]: <${token}> 'raw &amp; title'\r\n`;
  const next = replaceDestinations(
    source,
    resolvedImageChanges(source, queue.getSnapshot()),
  );
  assert.equal(
    next,
    source.replace(
      "![a [b] \\]][asset]",
      `![a [b] \\]](${asset(image.id).url} 'raw &amp; title')`,
    ),
  );
  assert.deepEqual(getPendingImageIds(next), []);
  const removed = replaceDestinations(
    source,
    removeImageReferences(source, [token]),
  );
  assert.equal(removed, source.replace("![a [b] \\]][asset]", ""));
  assert.ok(removed.includes(`[asset]: <${token}> 'raw &amp; title'`));
  const replacement = replaceDestinations(
    source,
    replaceImageReference(source, token, "/uploads/replacement.png"),
  );
  assert.equal(
    replacement,
    source.replace(
      "![a [b] \\]][asset]",
      "![a [b] \\]](/uploads/replacement.png 'raw &amp; title')",
    ),
  );
  queue.dispose();
});

test("removal and recovery match equivalent absolute API URLs using canonical identity", async () => {
  const { removeImageReferences, replaceImageReference } =
    await import("../src/features/post-editor/lib/image-destinations");
  const { PUBLIC_API_URL } =
    await import("../src/shared/config/public-api-url");
  const canonical = "/uploads/a.png";
  const alias = PUBLIC_API_URL + canonical;
  const source = `![inline](${alias}) ![photo][asset] [download][asset]\n\n[asset]: <${alias}> "title"\n`;
  assert.equal(
    replaceDestinations(source, removeImageReferences(source, [canonical])),
    `  [download][asset]\n\n[asset]: <${alias}> "title"\n`,
  );
  const recovered = replaceDestinations(
    source,
    replaceImageReference(source, canonical, "pending-upload:new"),
  );
  assert.equal(
    recovered,
    `![inline](pending-upload:new) ![photo](pending-upload:new "title") [download][asset]\n\n[asset]: <${alias}> "title"\n`,
  );
});

test("shortcut and collapsed reference replacements preserve alt selection and shared definitions", async () => {
  const { replaceImageReference, removeImageReferences } =
    await import("../src/features/post-editor/lib/image-destinations");
  for (const usage of ["![asset]", "![asset][]", "![asset][asset]"]) {
    const source = `${usage} [download][asset]\n\n[asset]: /uploads/a.png 'title'`;
    const changes = replaceImageReference(
      source,
      "/uploads/a.png",
      "/uploads/b.png",
    );
    assert.equal(
      replaceDestinations(source, changes),
      `![asset](/uploads/b.png 'title') [download][asset]\n\n[asset]: /uploads/a.png 'title'`,
    );
    const state = EditorState.create({ doc: source, selection: { anchor: 3 } });
    assert.equal(state.update({ changes }).state.selection.main.head, 3);
    assert.equal(
      replaceDestinations(
        source,
        removeImageReferences(source, ["/uploads/a.png"]),
      ),
      " [download][asset]\n\n[asset]: /uploads/a.png 'title'",
    );
  }
});

test("a completed image cannot lend its opener to an unrelated unfinished ordinary link", async () => {
  const { markerEditChanges } =
    await import("../src/features/post-editor/lib/image-destinations");
  const queue = new AttachmentQueue(async (_, id) => asset(id));
  const image = queue.add(file());
  await tick();
  const token = `pending-upload:${image.id}`;
  for (const source of [
    `![done](/uploads/old.png)\n\n[download](${token}`,
    `![done](/uploads/old.png) [download](<${token}`,
    `![done](/uploads/old.png)\nprose ](${token}`,
  ]) {
    assert.deepEqual(unresolvedImageIds(source, queue.getSnapshot()), []);
    assert.deepEqual(markerEditChanges(source, image.id, ""), []);
  }
  for (const source of [
    `![a [b] \\]](<${token}`,
    `![outer ![inner]](<${token}`,
    `![a \`[\`](\n<${token}`,
  ]) {
    assert.deepEqual(unresolvedImageIds(source, queue.getSnapshot()), [
      image.id,
    ]);
    assert.equal(markerEditChanges(source, image.id, "").length, 1);
  }
  queue.dispose();
});

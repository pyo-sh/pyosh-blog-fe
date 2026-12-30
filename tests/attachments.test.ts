import assert from "node:assert/strict";
import { test } from "node:test";
import { File } from "node:buffer";
import { EditorState, Transaction } from "@codemirror/state";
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
  removeImageReferences,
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

import { markdownLanguage } from "@codemirror/lang-markdown";
import { history, undo, redo, isolateHistory } from "@codemirror/commands";
import {
  uploadRanges,
  insertUploadPlaceholders,
  uploadCompletion,
  resumeUploadCompletion,
  uploadComment,
  replaceWithUploads,
  completedUploadChanges,
  pendingUploadRanges,
  reservedUploadRanges,
} from "../src/features/post-editor/lib/upload-placeholders";
import { imageUploadTargets } from "../src/features/post-editor/lib/image-destinations";

function ownedState(source = "") {
  return EditorState.create({
    doc: source,
    extensions: [uploadRanges, history()],
  });
}
const uploaded = (id: string) =>
  new Map([
    [
      id,
      {
        id,
        alt: "a [b]",
        kind: "body",
        blobUrl: "",
        status: "uploaded",
        progress: 100,
        uploadedUrl: `/uploads/${id}.png`,
      } as const,
    ],
  ]);

test("comment ownership maps typing; a pasted identical comment is blocked but never automatically replaced", () => {
  let state = ownedState("before\n");
  state = state.update(
    replaceWithUploads(state, [{ from: 7, to: 7 }], [{ id: "owned" }]),
  ).state;
  const original = state.doc.toString();
  state = state.update({
    changes: { from: 0, insert: uploadComment("owned") + "\n" },
  }).state;
  assert.equal(state.field(uploadRanges).length, 1);
  const changes = completedUploadChanges(state, uploaded("owned"));
  assert.equal(changes.length, 1);
  assert.equal(
    replaceDestinations(state.doc.toString(), changes),
    uploadComment("owned") + "\nbefore\n![a \\[b\\]](/uploads/owned.png)",
  );
  assert.equal(pendingUploadRanges(state.doc.toString()).length, 2);
  assert.equal(original, "before\n" + uploadComment("owned"));
});

test("owned comment survives a fence; code examples are excluded; removing the fence resumes completion", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "fence" }]),
  ).state;
  state = state.update({ changes: { from: 0, insert: "```md\n" } }).state;
  assert.equal(state.field(uploadRanges).length, 1);
  assert.deepEqual(completedUploadChanges(state, uploaded("fence")), []);
  assert.equal(
    pendingUploadRanges(state.doc.toString(), state.field(uploadRanges)).length,
    1,
  );
  assert.deepEqual(
    reservedUploadRanges(
      "`" +
        uploadComment("example") +
        "`\n\n```md\n" +
        uploadComment("other") +
        "\n```",
    ),
    [],
  );
  state = state.update({ changes: { from: 0, to: 6, insert: "" } }).state;
  assert.equal(completedUploadChanges(state, uploaded("fence")).length, 1);
});

test("deletion drops ownership; undo restores it; redo removes it without adopting typed comments", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "undo" }]),
  ).state;
  state = state.update({
    changes: { from: 0, to: state.doc.length, insert: "" },
    annotations: isolateHistory.of("full"),
  }).state;
  assert.deepEqual(state.field(uploadRanges), []);
  assert.deepEqual(completedUploadChanges(state, uploaded("undo")), []);
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(state.field(uploadRanges).length, 1);
  assert.equal(
    state.field(uploadRanges).some((range) => range.paused),
    false,
  );
  assert(
    redo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.deepEqual(state.field(uploadRanges), []);
});

test("empty legacy marker recovery registers a fresh comment and retains raw alt/title/shared links", () => {
  const source =
    "![raw [alt]](pending-upload: \"title\") ![ref][id] [download][id]\n\n[id]: pending-upload: 'shared'";
  let state = ownedState(source);
  const targets = imageUploadTargets(source, "pending-upload:");
  assert.equal(targets.length, 2);
  state = state.update(
    replaceWithUploads(state, targets, [{ id: "fresh" }]),
  ).state;
  assert.equal(state.field(uploadRanges).length, 2);
  const result = replaceDestinations(
    state.doc.toString(),
    completedUploadChanges(state, uploaded("fresh")),
  );
  assert.equal(
    result,
    "![raw [alt]](/uploads/fresh.png \"title\") ![ref](/uploads/fresh.png 'shared') [download][id]\n\n[id]: pending-upload: 'shared'",
  );
});

test("editor session can finish an upload while detached and retain undo state on reconfigure", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "tab" }]),
  ).state;
  state = state.update({
    changes: { from: 0, insert: "prefix\n" },
    annotations: isolateHistory.of("full"),
  }).state;
  state = state.update({
    changes: completedUploadChanges(state, uploaded("tab")),
    annotations: Transaction.addToHistory.of(false),
  }).state;
  assert.equal(state.doc.toString(), "prefix\n![a \\[b\\]](/uploads/tab.png)");
  assert.equal(state.field(uploadRanges).length, 0);
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(state.doc.toString(), "![a \\[b\\]](/uploads/tab.png)");
});

test("character-by-character fence removal and completion keep history anchors valid", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "fence-history" }]),
  ).state;
  state = state.update({
    changes: { from: 0, insert: "```\n" },
    userEvent: "input.type",
  }).state;
  for (let i = 0; i < 4; i++) {
    state = state.update({
      changes: { from: 0, to: 1, insert: "" },
      userEvent: "delete.forward",
    }).state;
    const changes = completedUploadChanges(state, uploaded("fence-history"));
    if (changes.length)
      state = state.update({
        changes,
        annotations: isolateHistory.of("full"),
      }).state;
  }
  assert.match(state.doc.toString(), /uploads\/fence-history/);
  while (
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    })
  ) {
    /* history must remain valid */
  }
  assert.equal(state.doc.toString(), "");
});

test("a deleted owned range maps through later typing and undo restores its exact ownership", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "restored" }]),
  ).state;
  state = state.update({
    changes: { from: 0, to: state.doc.length, insert: "" },
    annotations: isolateHistory.of("full"),
  }).state;
  state = state.update({
    changes: { from: 0, insert: "other" },
    annotations: isolateHistory.of("full"),
  }).state;
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(state.field(uploadRanges).length, 1);
  assert.equal(
    state.field(uploadRanges).some((range) => range.paused),
    false,
  );
});

test("reserved comment examples in image alt/title and raw HTML do not become recovery targets", () => {
  const source =
    '![example <!-- pyosh-upload:alt -->](url "<!-- pyosh-upload:title -->")\n\n<div>\n<!-- pyosh-upload:html -->\n</div>';
  assert.deepEqual(reservedUploadRanges(source), []);
});

test("undo completion waits for explicit resume before reusing the uploaded result", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "pause" }]),
  ).state;
  state = state.update({
    changes: completedUploadChanges(state, uploaded("pause")),
    annotations: [isolateHistory.of("full"), uploadCompletion.of(true)],
  }).state;
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(state.field(uploadRanges).length, 1);
  assert.deepEqual(completedUploadChanges(state, uploaded("pause")), []);
  state = state.update({
    changes: { from: 0, insert: "unrelated typing\n" },
  }).state;
  assert.deepEqual(completedUploadChanges(state, uploaded("pause")), []);
  state = state.update({ effects: resumeUploadCompletion.of("pause") }).state;
  assert.equal(completedUploadChanges(state, uploaded("pause")).length, 1);
});

test("unowned malformed reserved IDs still have an actionable recovery range", () => {
  const source = "<!-- pyosh-upload: -->\n<!-- pyosh-upload:bad id-->";
  assert.deepEqual(
    reservedUploadRanges(source).map(({ id }) => id),
    ["", "bad id"],
  );
});

test("undo of a multi-marker deletion restores every owned range at its position inside the deleted text", () => {
  let state = ownedState("prefix\n");
  state = state.update(
    replaceWithUploads(
      state,
      [{ from: 7, to: 7 }],
      [{ id: "first" }, { id: "second" }, { id: "third" }],
    ),
  ).state;
  const original = state.doc.toString();
  const owned = state.field(uploadRanges);
  state = state.update({
    changes: { from: 0, to: state.doc.length, insert: "" },
    annotations: isolateHistory.of("full"),
  }).state;
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(state.doc.toString(), original);
  assert.deepEqual(state.field(uploadRanges), owned);
});

test("an unterminated literal example cannot consume a later reserved comment", () => {
  const source = "`<!-- pyosh-upload:example`\n\n<!-- pyosh-upload:abc -->";
  assert.deepEqual(
    reservedUploadRanges(source).map(({ id }) => id),
    ["abc"],
  );
  assert.deepEqual(
    reservedUploadRanges(
      "```md\n<!-- pyosh-upload:example\n```\n\n<!-- pyosh-upload:abc -->",
    ).map(({ id }) => id),
    ["abc"],
  );
});

test("undo of ordinary typing during an active upload never pauses its completion", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(state, [{ from: 0, to: 0 }], [{ id: "typing" }]),
  ).state;
  state = state.update({
    changes: { from: state.doc.length, insert: "typed text" },
    annotations: isolateHistory.of("full"),
  }).state;
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(completedUploadChanges(state, uploaded("typing")).length, 1);
});

test("undoing one completion pauses only its restored range and other uploads can finish independently", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(
      state,
      [{ from: 0, to: 0 }],
      [{ id: "first" }, { id: "second" }],
    ),
  ).state;
  state = state.update({
    changes: completedUploadChanges(state, uploaded("first")),
    annotations: [isolateHistory.of("full"), uploadCompletion.of(true)],
  }).state;
  assert(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  );
  assert.equal(
    state.field(uploadRanges).find(({ id }) => id === "first")?.paused,
    true,
  );
  assert.equal(
    state.field(uploadRanges).find(({ id }) => id === "second")?.paused,
    undefined,
  );
  const images = new Map([...uploaded("first"), ...uploaded("second")]);
  const changes = completedUploadChanges(state, images);
  assert.equal(changes.length, 1);
  state = state.update({
    changes,
    annotations: [isolateHistory.of("full"), uploadCompletion.of(true)],
  }).state;
  assert.equal(
    state.doc.toString(),
    uploadComment("first") + "\n![a \\[b\\]](/uploads/second.png)",
  );
  assert.deepEqual(completedUploadChanges(state, images), []);
});

test("reserved comments are bounded within HTML comment nodes even with trailing prose and adjacent comments", () => {
  const source =
    "<!-- normal --> <!-- pyosh-upload:a --> after <!-- pyosh-upload:b -->";
  const ranges = reservedUploadRanges(source);
  assert.deepEqual(
    ranges.map(({ id }) => id),
    ["a", "b"],
  );
  assert.deepEqual(
    ranges.map(({ from, to }) => source.slice(from, to)),
    [uploadComment("a"), uploadComment("b")],
  );
  assert.deepEqual(
    reservedUploadRanges(
      "<!-- normal example <!-- pyosh-upload:literal --> -->",
    ),
    [],
  );
});

test("recovery completes images in link text while preserving the surrounding link and excluding link destinations", () => {
  const source =
    '[![raw [alt]](/uploads/expired.png "image title")](https://example.com/path "link title")';
  let state = ownedState(source);
  const targets = imageUploadTargets(source, "/uploads/expired.png");
  assert.equal(targets.length, 1);
  state = state.update(
    replaceWithUploads(state, targets, [{ id: "linked" }]),
  ).state;
  const changes = completedUploadChanges(state, uploaded("linked"));
  assert.equal(changes.length, 1);
  assert.equal(
    replaceDestinations(state.doc.toString(), changes),
    source.replace("/uploads/expired.png", "/uploads/linked.png"),
  );
  assert.deepEqual(
    reservedUploadRanges(
      "[label](<!-- pyosh-upload:destination -->) [`<!-- pyosh-upload:code -->`](https://example.com)",
    ),
    [],
  );
});

test("progress-only snapshots never parse a document and source analysis is reused between status and completion", () => {
  const parser = markdownLanguage.parser;
  const original = parser.parse;
  let calls = 0;
  parser.parse = function (...args: Parameters<typeof original>) {
    calls++;
    return original.apply(this, args);
  };
  try {
    const id = "parse-" + crypto.randomUUID();
    let state = ownedState("large post ".repeat(1000) + "\n\n");
    state = state.update(
      replaceWithUploads(
        state,
        [{ from: state.doc.length, to: state.doc.length }],
        [{ id }],
      ),
    ).state;
    const pending = new Map(
      [...uploaded(id)].map(([key, image]) => [
        key,
        { ...image, uploadedUrl: undefined },
      ]),
    );
    assert.deepEqual(completedUploadChanges(state, pending), []);
    assert.equal(calls, 0);
    const source = state.doc.toString();
    for (let i = 0; i < 20; i++) {
      assert.equal(reservedUploadRanges(source).length, 1);
      assert.deepEqual(
        completedUploadChanges(
          state,
          new Map(
            [...pending].map(([key, image]) => [
              key,
              { ...image, progress: i },
            ]),
          ),
        ),
        [],
      );
    }
    assert.equal(calls, 1);
    assert.equal(completedUploadChanges(state, uploaded(id)).length, 1);
    assert.equal(calls, 1);
  } finally {
    parser.parse = original;
  }
});

test("mixed-case pending URI schemes preserve opaque IDs and use the same comparison for removal and reselection", () => {
  const source =
    '![inline](PENDING-UPLOAD:AbC) ![ref][B] [download][B] `![literal](PeNdInG-UpLoAd:Code)`\n\n[B]: PeNdInG-UpLoAd:Def "title"';
  assert.deepEqual(getPendingImageIds(source), ["AbC", "Def"]);
  assert.equal(imageUploadTargets(source, "pending-upload:AbC").length, 1);
  assert.equal(imageUploadTargets(source, "pending-upload:abc").length, 0);
  const changes = removeImageReferences(source, [
    "pending-upload:AbC",
    "pending-upload:Def",
  ]);
  const removed = replaceDestinations(source, changes);
  assert.deepEqual(getPendingImageIds(removed), []);
  assert(removed.includes("[download][B]"));
  assert(removed.includes('[B]: PeNdInG-UpLoAd:Def "title"'));
  assert(removed.includes("`![literal](PeNdInG-UpLoAd:Code)`"));
  let state = ownedState(source);
  state = state.update(
    replaceWithUploads(
      state,
      imageUploadTargets(source, "pending-upload:Def"),
      [{ id: "mixed" }],
    ),
  ).state;
  const result = replaceDestinations(
    state.doc.toString(),
    completedUploadChanges(state, uploaded("mixed")),
  );
  assert(result.includes('![ref](/uploads/mixed.png "title") [download][B]'));
  assert.deepEqual(getPendingImageIds(result), ["AbC"]);
});

test("local image placeholders retain the trimmed selection for only the first file through completion and history", () => {
  const selected = "  Descriptive [text]  ";
  let state = EditorState.create({
    doc: selected,
    selection: { anchor: 0, head: selected.length },
    extensions: [uploadRanges, history()],
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      state = state.update(spec).state;
    },
    focus() {},
  } as unknown as import("@codemirror/view").EditorView;
  insertUploadPlaceholders(view, [{ id: "selected" }, { id: "filename" }]);
  assert.equal(state.field(uploadRanges)[0].altOverride, "Descriptive [text]");
  assert.equal(state.field(uploadRanges)[1].altOverride, undefined);
  const images = new Map([...uploaded("selected"), ...uploaded("filename")]);
  state = state.update({
    changes: completedUploadChanges(state, images),
    annotations: [isolateHistory.of("full"), uploadCompletion.of(true)],
  }).state;
  const completed =
    "![Descriptive \\[text\\]](/uploads/selected.png)\n![a \\[b\\]](/uploads/filename.png)";
  assert.equal(state.doc.toString(), completed);
  assert(
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state;
      },
    }),
  );
  assert.equal(state.field(uploadRanges)[0].altOverride, "Descriptive [text]");
  assert(
    redo({
      state,
      dispatch: (tr) => {
        state = tr.state;
      },
    }),
  );
  assert.equal(state.doc.toString(), completed);
  assert(
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state;
      },
    }),
  );
  assert(
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state;
      },
    }),
  );
  assert.equal(state.doc.toString(), selected);
});

test("a fresh-file recovery preserves the selected alt owned by the replaced placeholder", () => {
  let state = ownedState();
  state = state.update(
    replaceWithUploads(
      state,
      [{ from: 0, to: 0 }],
      [{ id: "failed", altOverride: "selected description" }],
    ),
  ).state;
  state = state.update(
    replaceWithUploads(state, state.field(uploadRanges), [
      { id: "replacement" },
    ]),
  ).state;
  assert.equal(
    state.field(uploadRanges)[0].altOverride,
    "selected description",
  );
  assert.equal(
    replaceDestinations(
      state.doc.toString(),
      completedUploadChanges(state, uploaded("replacement")),
    ),
    "![selected description](/uploads/replacement.png)",
  );
});

test("recovery replaces the outer image destination while preserving nested alt source and title", () => {
  const source =
    '![outer ![inner](/uploads/inner.png)](</uploads/expired.png> "title")';
  let state = ownedState(source);
  const targets = imageUploadTargets(source, "/uploads/expired.png");
  assert.equal(targets.length, 1);
  state = state.update(
    replaceWithUploads(state, targets, [{ id: "fixed" }]),
  ).state;
  assert.equal(
    replaceDestinations(
      state.doc.toString(),
      completedUploadChanges(state, uploaded("fixed")),
    ),
    source.replace("/uploads/expired.png", "/uploads/fixed.png"),
  );
});

test("incomplete attachment IDs that extend a hexadecimal prefix stay untouched", () => {
  for (const tail of [
    "abcXYZ",
    "abc>XYZ",
    "abc\u00a0XYZ",
    "<abc XYZ",
    "<abc)XYZ",
  ]) {
    const destination = tail.startsWith("<")
      ? `<pending-upload:${tail.slice(1)}`
      : `pending-upload:${tail}`;
    const unfinished = `![second](${destination}`;
    const original = `![first](pending-upload:abc)\n\n${unfinished}`;
    assert.equal(
      replaceDestinations(
        original,
        removeImageReferences(original, ["pending-upload:abc"]),
      ),
      `\n\n${unfinished}`,
    );
  }
});

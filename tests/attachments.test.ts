import assert from "node:assert/strict";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { ApiResponseError } from "../src/shared/api/types";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, type Transaction } from "@codemirror/state";
import {
  addAttachmentRanges,
  attachmentHistory,
  attachmentRanges,
  blockRange,
  completeRange,
  legacyAttachmentComments,
  removeRanges,
  type AttachmentRange,
} from "../src/features/post-editor/lib/attachment-ranges";
import { imageUploadTargets } from "../src/features/post-editor/lib/image-destinations";
import {
  AttachmentQueue,
  getPendingImageIds,
} from "../src/features/post-editor/lib/image-handler";
import {
  PostEditSession,
  thumbnailField,
} from "../src/features/post-editor/lib/post-edit-session";
import type { TemporaryAsset } from "../src/entities/asset/model";

function testRange(key: number, from: number, to = from): AttachmentRange {
  return {
    key,
    order: key,
    from,
    to,
    kind: "insert",
    uploadId: String(key),
    label: "image",
  };
}

function controlledEditor(doc = "") {
  let state = EditorState.create({
    doc,
    extensions: [history(), attachmentRanges],
  });
  return {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction) {
      state = transaction.state;
    },
  };
}

test("empty attachment insertion and removal have real undo and redo events", () => {
  const editor = controlledEditor();
  editor.dispatch(editor.state.update(addAttachmentRanges([testRange(1, 0)])));
  assert.equal(editor.state.doc.toString(), "");
  assert.equal(undo(editor), true);
  assert.deepEqual(editor.state.field(attachmentRanges), []);
  assert.equal(redo(editor), true);
  assert.equal(editor.state.field(attachmentRanges)[0].key, 1);
  editor.dispatch(
    editor.state.update({
      effects: removeRanges.of([1]),
      annotations: attachmentHistory,
    }),
  );
  assert.equal(editor.state.field(attachmentRanges).length, 0);
  assert.equal(undo(editor), true);
  assert.equal(editor.state.field(attachmentRanges)[0].key, 1);
});

test("completion undo preserves adjacent ownership, pauses the restored range and can redo", () => {
  const editor = controlledEditor("alt");
  const ranges = [testRange(1, 0, 3), testRange(2, 3), testRange(3, 3)];
  editor.dispatch(editor.state.update(addAttachmentRanges(ranges)));
  editor.dispatch(
    editor.state.update({
      changes: { from: 3, insert: "\n![second](/uploads/second.png)" },
      effects: completeRange.of(2),
      annotations: attachmentHistory,
    }),
  );
  assert.equal(
    editor.state.field(attachmentRanges)[1].from,
    editor.state.doc.length,
  );
  assert.equal(undo(editor), true);
  assert.equal(editor.state.doc.toString(), "alt");
  assert.deepEqual(
    editor.state
      .field(attachmentRanges)
      .map(({ key, from, to, paused }) => [key, from, to, !!paused]),
    [
      [1, 0, 3, false],
      [2, 3, 3, true],
      [3, 3, 3, false],
    ],
  );
  assert.equal(redo(editor), true);
  assert.deepEqual(
    editor.state.field(attachmentRanges).map(({ key }) => key),
    [1, 3],
  );
});

test("deleting selected body text drops an owned point and undo restores the original offset", () => {
  const editor = controlledEditor("abc");
  editor.dispatch(editor.state.update(addAttachmentRanges([testRange(1, 1)])));
  editor.dispatch(
    editor.state.update({
      changes: { from: 0, to: 3, insert: "" },
      userEvent: "delete.selection",
    }),
  );
  assert.equal(editor.state.field(attachmentRanges).length, 0);
  assert.equal(undo(editor), true);
  assert.equal(editor.state.field(attachmentRanges)[0].from, 1);
});

test("renderer-visible image addresses exclude nested alt text and include images inside links", () => {
  const nested =
    "![outer ![literal](pending-upload:nested)](https://example.com/outer.png)";
  const link =
    '[![old](PeNdInG-UpLoAd:linked "caption")](https://example.com "title")';
  const source = nested + "\n\n" + link;
  assert.deepEqual(getPendingImageIds(source), ["linked"]);
  assert.deepEqual(imageUploadTargets(source, "pending-upload:nested"), []);
  const targets = imageUploadTargets(source, "pending-upload:linked");
  assert.deepEqual(
    targets.map(({ from, to, imagePrefix, imageSuffix }) => ({
      from,
      to,
      imagePrefix,
      imageSuffix,
    })),
    [
      {
        from: nested.length + 3,
        to:
          nested.length +
          3 +
          '[![old](PeNdInG-UpLoAd:linked "caption")'.length -
          1,
        imagePrefix: "![old](",
        imageSuffix: ' "caption")',
      },
    ],
  );
});

test("shared reference recovery retains the raw alt and title without touching the definition", () => {
  const source =
    '![old \\[alt\\]][ref] [download][ref]\n\n[ref]: <pending-upload:> "shared title"';
  const [target] = imageUploadTargets(source, "pending-upload:");
  assert.equal(source.slice(target.from, target.to), "![old \\[alt\\]][ref]");
  assert.equal(target.imagePrefix, "![old \\[alt\\]](");
  assert.equal(target.imageSuffix, ' "shared title")');
  assert.deepEqual(getPendingImageIds(source), [""]);
});

test("only actual comments are legacy recovery targets", () => {
  const source =
    "`<!-- pyosh-upload:example -->`\n\n<!-- pyosh-upload:one -->\n\n<!-- pyosh-upload: -->";
  assert.deepEqual(
    legacyAttachmentComments(source).map(({ id }) => id),
    ["one", ""],
  );
});

function deferredSession(contentMd = "") {
  const pending = new Map<string, (asset: TemporaryAsset) => void>();
  const progress = new Map<string, (value: number) => void>();
  const queue = new AttachmentQueue(
    (file, _id, options) =>
      new Promise<TemporaryAsset>((resolve) => {
        // Ignore cancellation here deliberately. The queue must ignore late responses.
        pending.set(file.name, resolve);
        if (options.onProgress) progress.set(file.name, options.onProgress);
      }),
  );
  const session = new PostEditSession({ contentMd, thumbnailUrl: "" }, queue);
  session.start();
  const upload = (name: string, kind?: "body" | "thumbnail") =>
    queue.add(new File(["image"], `${name}.png`, { type: "image/png" }), kind);
  async function finish(name: string) {
    const fileName = `${name}.png`;
    await setImmediate();
    const item = pending.get(fileName);
    assert.ok(item);
    item({ url: `/uploads/${fileName}` } as TemporaryAsset);
    await setImmediate();
  }
  return { session, upload, finish, progress };
}

test("same-position uploads publish in insertion order even when results arrive in reverse", async () => {
  const { session, upload, finish } = deferredSession();
  try {
    session.insert([upload("first"), upload("second"), upload("third")]);
    assert.equal(session.getSnapshot().doc.toString(), "");
    assert.deepEqual(session.beginSave(), { status: "pending" });
    await finish("third");
    await finish("second");
    await finish("first");
    assert.equal(
      session.getSnapshot().doc.toString(),
      ["first", "second", "third"]
        .map((name) => `![${name}](/uploads/${name}.png)`)
        .join("\n"),
    );
  } finally {
    session.stop();
  }
});

test("explicit removal revokes ownership before a late response", async () => {
  const { session, upload, finish } = deferredSession("original");
  try {
    const image = upload("late");
    session.insert([image]);
    await setImmediate();
    session.removeAttachment(image.id, false);
    await finish("late");
    assert.deepEqual(session.beginSave(), {
      status: "ready",
      content: { contentMd: "original", thumbnailUrl: "" },
    });
  } finally {
    session.stop();
  }
});

test("save drains completed results, snapshots body and thumbnail, and releases the lock", async () => {
  const { session, upload, finish } = deferredSession("current body");
  try {
    session.attachThumbnail(upload("old-thumbnail", "thumbnail"));
    await setImmediate();
    session.attachThumbnail(upload("current-thumbnail", "thumbnail"));
    await finish("old-thumbnail");
    assert.deepEqual(session.beginSave(), { status: "pending" });

    await finish("current-thumbnail");
    const result = session.beginSave();
    assert.deepEqual(result, {
      status: "ready",
      content: {
        contentMd: "current body",
        thumbnailUrl: "/uploads/current-thumbnail.png",
      },
    });
    assert.equal(session.getSnapshot().readOnly, true);
    session.setThumbnail("replacement");
    assert.equal(
      session.getSnapshot().field(thumbnailField).url,
      "/uploads/current-thumbnail.png",
    );
    assert.deepEqual(session.beginSave(), { status: "locked" });
    session.endSave();
    assert.equal(session.getSnapshot().readOnly, false);
    assert.deepEqual(session.beginSave(), result);
  } finally {
    session.stop();
  }
});

test("CodeMirror-normalized initial and refreshed line endings do not mark a post dirty", () => {
  const { session } = deferredSession("first\r\nsecond");
  try {
    assert.equal(session.isDirty(session.getSnapshot()), false);
    session.reset({ contentMd: "another\r\nline", thumbnailUrl: "" });
    assert.equal(session.getSnapshot().doc.toString(), "another\nline");
    assert.equal(session.isDirty(session.getSnapshot()), false);
  } finally {
    session.stop();
  }
});

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const file = (name = "image.png") =>
  new File(["png"], name, { type: "image/png" });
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
    clearCsrfToken();
    let finishToken!: (response: Response) => void;
    let tokenRequests = 0;
    globalThis.fetch = () => {
      tokenRequests++;
      return new Promise((resolve) => { finishToken = resolve; });
    };
    status = 201;
    response = { assets: [asset(id)] };
    const countBeforeCancel = requests.length;
    const controller = new AbortController();
    const canceled = uploadTemporaryAsset(file(), id, { signal: controller.signal });
    const unaffected = uploadTemporaryAsset(file(), id, options);
    controller.abort();
    await assert.rejects(canceled, { name: "AbortError" });
    assert.equal(requests.length, countBeforeCancel);
    assert.equal(tokenRequests, 1);
    finishToken(new Response(JSON.stringify({ token: "shared-token" })));
    assert.equal((await unaffected).url, asset(id).url);
    assert.equal(requests.length, countBeforeCancel + 1);
    assert.equal(requests.at(-1)?.csrf, "shared-token");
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

test("canceling all stalled preparations releases the three slots and allows retry", async () => {
  let preparations = 0;
  const calls: string[] = [];
  const queue = new AttachmentQueue(
    async (_, id) => {
      calls.push(id);
      return asset(id);
    },
    () => ++preparations <= 3 ? new Promise(() => {}) : Promise.resolve(2),
  );
  try {
    const stalled = Array.from({ length: 3 }, () => queue.add(file()));
    await tick();
    const next = queue.add(file());
    await tick();
    assert.equal(queue.getSnapshot().get(next.id)?.status, "pending");
    for (const image of stalled) queue.cancel(image.id);
    queue.retry(stalled[0].id);
    await tick();
    assert.deepEqual(new Set(calls), new Set([next.id, stalled[0].id]));
    assert.equal(queue.getSnapshot().get(next.id)?.status, "uploaded");
    assert.equal(queue.getSnapshot().get(stalled[0].id)?.status, "uploaded");
    assert.equal(queue.getSnapshot().get(stalled[1].id)?.status, "canceled");
  } finally {
    queue.dispose();
  }
});

test("a category preparation timeout releases the slot and keeps the file retryable", async (t) => {
  const timeout = new AbortController();
  const timeoutMock = t.mock.method(AbortSignal, "timeout", () => timeout.signal);
  let preparations = 0;
  const queue = new AttachmentQueue(
    async (_, id) => asset(id),
    () => ++preparations === 1 ? new Promise(() => {}) : Promise.resolve(2),
  );
  try {
    const image = queue.add(file());
    await tick();
    timeout.abort(new DOMException("Timed out", "TimeoutError"));
    await tick();
    assert.equal(queue.getSnapshot().get(image.id)?.status, "error");
    assert.ok(queue.getSnapshot().get(image.id)?.file);
    timeoutMock.mock.restore();
    queue.retry(image.id);
    await tick();
    assert.equal(queue.getSnapshot().get(image.id)?.status, "uploaded");
  } finally {
    queue.dispose();
  }
});

test("editing a tracked image description keeps its destination ownership", () => {
  const original = '![old](/uploads/original.png "title")';
  const editor = controlledEditor(original);
  editor.dispatch(
    editor.state.update(
      addAttachmentRanges([
        {
          ...testRange(1, 0, original.length),
          kind: "image",
          url: "/uploads/original.png",
        },
      ]),
    ),
  );
  editor.dispatch(
    editor.state.update({ changes: { from: 2, to: 5, insert: "edited alt" } }),
  );
  assert.equal(
    editor.state.field(attachmentRanges)[0].to,
    editor.state.doc.length,
  );
  const [target] = imageUploadTargets(
    editor.state.doc.toString(),
    "/uploads/original.png",
  );
  assert.equal(
    editor.state.sliceDoc(target.replaceFrom, target.replaceTo),
    "/uploads/original.png",
  );
  editor.dispatch(
    editor.state.update({
      changes: {
        from: target.replaceFrom,
        to: target.replaceTo,
        insert: "/uploads/manual.png",
      },
    }),
  );
  assert.equal(editor.state.field(attachmentRanges).length, 0);
});

test("changing a shared definition retires the owned recovery and undo restores ownership", () => {
  const source =
    '![photo][ref] [download][ref]\n\n[ref]: pending-upload:original "shared"';
  const editor = controlledEditor(source);
  const [target] = imageUploadTargets(source, "pending-upload:original");
  editor.dispatch(
    editor.state.update(
      addAttachmentRanges([
        {
          ...testRange(1, target.from, target.to),
          kind: "image",
          url: "pending-upload:original",
          reference: true,
        },
      ]),
    ),
  );
  const from = source.indexOf("pending-upload:original");
  editor.dispatch(
    editor.state.update({
      changes: {
        from,
        to: from + "pending-upload:original".length,
        insert: "/uploads/manual.png",
      },
    }),
  );
  assert.equal(editor.state.field(attachmentRanges).length, 0);
  assert.equal(undo(editor), true);
  assert.equal(editor.state.field(attachmentRanges)[0].uploadId, "1");
});

test("redoing a completion puts pending later slots after the restored image", () => {
  const editor = controlledEditor();
  editor.dispatch(
    editor.state.update(
      addAttachmentRanges([testRange(1, 0), testRange(2, 0)]),
    ),
  );
  const first = "![first](/uploads/first.png)";
  editor.dispatch(
    editor.state.update({
      changes: { from: 0, insert: first },
      effects: completeRange.of(1),
      annotations: attachmentHistory,
    }),
  );
  assert.equal(undo(editor), true);
  assert.equal(redo(editor), true);
  const [pending] = editor.state.field(attachmentRanges);
  assert.equal(pending.key, 2);
  assert.equal(pending.from, first.length);
  editor.dispatch(
    editor.state.update({
      changes: {
        from: pending.from,
        insert: "\n![second](/uploads/second.png)",
      },
      effects: completeRange.of(2),
      annotations: attachmentHistory,
    }),
  );
  assert.equal(
    editor.state.doc.toString(),
    first + "\n![second](/uploads/second.png)",
  );
});

test("undoing a completion after correcting placement restores an actionable range", () => {
  const original = "```md\nexample\n";
  const editor = controlledEditor(original);
  editor.dispatch(
    editor.state.update(addAttachmentRanges([testRange(1, original.length)])),
  );
  editor.dispatch(
    editor.state.update({
      effects: blockRange.of(1),
    }),
  );
  editor.dispatch(editor.state.update({ changes: { from: 0, to: 6 } }));
  const [range] = editor.state.field(attachmentRanges);
  assert.equal(range.blocked, true);
  editor.dispatch(
    editor.state.update({
      changes: { from: range.from, insert: "![fixed](/uploads/fixed.png)" },
      effects: completeRange.of(range.key),
      annotations: attachmentHistory,
    }),
  );
  assert.equal(undo(editor), true);
  assert.equal(editor.state.field(attachmentRanges)[0].paused, true);
  assert.equal(editor.state.field(attachmentRanges)[0].blocked, false);
});

test("legacy recovery distinguishes opaque IDs that differ by trailing whitespace", () => {
  const source = "![first](<pending-upload:x >) ![second](pending-upload:x)";
  assert.deepEqual(getPendingImageIds(source), ["x ", "x"]);
  const [first] = imageUploadTargets(source, "pending-upload:x ");
  const [second] = imageUploadTargets(source, "pending-upload:x");
  assert.equal(
    source.slice(first.from, first.to),
    "![first](<pending-upload:x >)",
  );
  assert.equal(
    source.slice(second.from, second.to),
    "![second](pending-upload:x)",
  );
  assert.equal(imageUploadTargets(source, "pending-upload:x ").length, 1);
  assert.equal(imageUploadTargets(source, "pending-upload:x").length, 1);
});

test("discarding a canceled thumbnail replacement preserves the selected URL", async () => {
  const { session, upload, finish } = deferredSession();
  try {
    session.setThumbnail("/uploads/original.png");
    const replacement = upload("new-thumbnail", "thumbnail");
    session.attachThumbnail(replacement);
    await setImmediate();
    assert.equal(
      session.getSnapshot().field(thumbnailField).url,
      "/uploads/original.png",
    );
    assert.deepEqual(session.beginSave(), { status: "pending" });
    session.discardThumbnailUpload(replacement.id);
    await finish("new-thumbnail");
    assert.deepEqual(session.beginSave(), {
      status: "ready",
      content: { contentMd: "", thumbnailUrl: "/uploads/original.png" },
    });
  } finally {
    session.stop();
  }
});

test("blocked attachments share fence analysis after typing and ignore upload progress", async (t) => {
  const opening = "```md\n";
  const source = opening + "example\n".repeat(5000);
  const { session, upload, finish, progress } = deferredSession(source);
  try {
    session["dispatch"]({ selection: { anchor: opening.length + 3 } });
    session.insert([upload("one"), upload("two"), upload("three")]);
    await finish("one");
    await finish("two");
    await finish("three");
    assert.equal(session.getSnapshot().field(attachmentRanges).filter(({ blocked }) => blocked).length, 3);

    session.attachThumbnail(upload("thumb", "thumbnail"));
    await setImmediate();
    const notify = progress.get("thumb.png");
    assert.ok(notify);
    const parse = t.mock.method(markdownLanguage.parser, "parse");
    for (let i = 0; i < 5; i++) {
      notify(i * 10);
      await setImmediate();
    }
    assert.equal(parse.mock.callCount(), 0);

    for (let i = 0; i < 5; i++) {
      session["dispatch"]({
        changes: { from: session.getSnapshot().doc.length, insert: "x" },
      });
      await setImmediate();
    }
    assert.equal(parse.mock.callCount(), 0);
    // Force the same scheduled work to finish through the save entry point.
    assert.deepEqual(session.beginSave(), { status: "pending" });
    assert.equal(parse.mock.callCount(), 1);
    assert.deepEqual(session.beginSave(), { status: "pending" });
    assert.equal(parse.mock.callCount(), 1);

    await finish("thumb");
    session["dispatch"]({ changes: { from: 0, to: opening.length } });
    const result = session.beginSave();
    assert.equal(result.status, "ready");
    if (result.status === "ready") {
      assert.match(result.content.contentMd, /!\[one\]\(\/uploads\/one.png\).*\n!\[two\]\(\/uploads\/two.png\)\n!\[three\]\(\/uploads\/three.png\)/);
      assert.equal(result.content.thumbnailUrl, "/uploads/thumb.png");
    }
  } finally {
    session.stop();
  }
});

test("automatic fence recovery applies only live ranges and undo pauses the result", async () => {
  const opening = "```md\n";
  const { session, upload, finish } = deferredSession(opening + "example");
  try {
    const first = upload("live");
    const removed = upload("removed");
    session["dispatch"]({ selection: { anchor: opening.length + 3 } });
    session.insert([first, removed]);
    await finish("live");
    await finish("removed");
    session["dispatch"]({ changes: { from: 0, to: opening.length } });
    session.removeAttachment(removed.id, false);

    await delay(200);
    assert.equal(session.getSnapshot().doc.toString(), "exa![live](/uploads/live.png)mple");
    const editor = {
      get state() { return session.getSnapshot(); },
      dispatch(transaction: Transaction) { session["accept"](transaction.state); },
    };
    assert.equal(undo(editor), true);
    await delay(200);
    assert.equal(session.getSnapshot().doc.toString(), "example");
    assert.equal(session.getSnapshot().field(attachmentRanges)[0].paused, true);
    assert.equal(redo(editor), true);
    assert.equal(session.getSnapshot().doc.toString(), "exa![live](/uploads/live.png)mple");
  } finally {
    session.stop();
  }
});

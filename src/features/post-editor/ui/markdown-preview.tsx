"use client";

import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { attachScrollSync } from "../lib/scroll-sync";
import type { EditorView } from "@codemirror/view";
import { cn } from "@shared/lib/style-utils";

interface MarkdownPreviewProps {
  value: string;
  sourceValue?: string;
  editorView?: EditorView | null;
  containerRef?: RefObject<HTMLDivElement>;
  className?: string;
  headerTitle?: string;
  showHeader?: boolean;
}

interface RenderedPreview {
  value: string;
  sourceValue: string;
  html: string;
}

export function MarkdownPreview({
  value,
  sourceValue = value,
  editorView,
  containerRef,
  className,
  headerTitle = "Preview",
  showHeader = true,
}: MarkdownPreviewProps) {
  const [rendered, setRendered] = useState<RenderedPreview | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const latestInputRef = useRef({ value, sourceValue });
  const internalContainerRef = useRef<HTMLDivElement>(null);
  const scrollRef = containerRef ?? internalContainerRef;
  const syncRef = useRef<ReturnType<typeof attachScrollSync> | null>(null);

  useLayoutEffect(() => {
    latestInputRef.current = { value, sourceValue };
  }, [value, sourceValue]);

  useEffect(() => {
    const worker = new Worker(
      new URL("./markdown-preview.worker.ts", import.meta.url),
    );
    workerRef.current = worker;

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) return;

    const id = ++requestIdRef.current;
    setIsRendering(true);
    worker.onmessage = (
      event: MessageEvent<{ id: number; html?: string; error?: string }>,
    ) => {
      const latest = latestInputRef.current;
      if (
        event.data.id !== id ||
        id !== requestIdRef.current ||
        latest.value !== value ||
        latest.sourceValue !== sourceValue
      )
        return;

      if (event.data.error) {
        setError(event.data.error);
      } else {
        setRendered({ value, sourceValue, html: event.data.html ?? "" });
        setError(null);
      }
      setIsRendering(false);
    };

    const timeoutId = window.setTimeout(
      () => {
        worker.postMessage({ id, value });
      },
      id === 1 ? 0 : 120,
    );

    return () => window.clearTimeout(timeoutId);
  }, [value, sourceValue]);

  useLayoutEffect(() => {
    if (!editorView || !scrollRef.current) return;
    const sync = attachScrollSync(editorView, scrollRef.current);
    syncRef.current = sync;

    return () => {
      sync.dispose();
      syncRef.current = null;
    };
  }, [editorView, scrollRef]);

  useLayoutEffect(() => {
    const current =
      !error &&
      rendered?.value === value &&
      rendered.sourceValue === sourceValue;
    syncRef.current?.setSource(current ? sourceValue : null);
  }, [editorView, scrollRef, rendered, error, value, sourceValue]);

  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 flex-col overflow-hidden bg-background-1",
        className,
      )}
    >
      {showHeader ? (
        <div className="flex items-center justify-between border-b border-border-3 bg-background-2 px-4 py-3 text-xs font-medium text-text-4">
          <span>{headerTitle}</span>
          <span>{isRendering ? "렌더링 중" : "실시간 반영"}</span>
        </div>
      ) : null}

      <div
        ref={scrollRef}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          editorView && "[overflow-anchor:none]",
        )}
      >
        {error ? (
          <div className="p-6 text-sm text-negative-1">{error}</div>
        ) : (
          <div
            className="markdown-content post-markdown prose max-w-none break-keep px-6 py-5"
            dangerouslySetInnerHTML={{ __html: rendered?.html ?? "" }}
          />
        )}
      </div>
    </div>
  );
}

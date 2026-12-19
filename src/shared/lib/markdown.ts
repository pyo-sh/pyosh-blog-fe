import GithubSlugger from "github-slugger";
import { toString } from "mdast-util-to-string";
import rehypeExternalLinks from "rehype-external-links";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { normalizeAssetUrl } from "./asset-url";
import type { RehypeShikiOptions } from "@shikijs/rehype";
import type { Element, Root, RootContent } from "hast";

export interface TocItem {
  id: string;
  text: string;
  level: 1 | 2 | 3;
}

const HEADING_ID_PREFIX = "user-content-";
const shikiLanguages: NonNullable<RehypeShikiOptions["langs"]> = [
  "bash",
  "css",
  "html",
  "javascript",
  "json",
  "jsx",
  "markdown",
  "shellscript",
  "tsx",
  "typescript",
];
const shikiOptions: RehypeShikiOptions = {
  theme: "github-dark",
  langs: shikiLanguages,
  lazy: true,
  fallbackLanguage: "text",
};

// <img> 노드에 loading="lazy" decoding="async" 속성 추가
function rehypeLazyImages() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName === "img") {
        node.properties.loading = "lazy";
        node.properties.decoding = "async";
      }
    });
  };
}

function rehypeNormalizeAssetImages() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "img") {
        return;
      }

      const src = node.properties.src;

      if (typeof src !== "string") {
        return;
      }

      node.properties.src = normalizeAssetUrl(src);
    });
  };
}

// Wrap sanitized tables so horizontal scrolling does not change table layout.
// Shiki replaces highlighted pre nodes with fragments, so save positions first.
function rehypeCaptureSourceLines() {
  return (tree: Root, file: { data: Record<string, unknown> }) => {
    if (file.data.includeSourceLines) {
      file.data.sourceLines = tree.children.map(
        (node) => node.position?.start.line,
      );
    }
  };
}

function rehypeApplySourceLines() {
  return (tree: Root, file: { data: Record<string, unknown> }) => {
    const lines = file.data.sourceLines as
      | Array<number | undefined>
      | undefined;
    if (!lines) return;

    (tree.children as Array<RootContent | Root>).forEach((node, index) => {
      const block = node.type === "root" ? node.children[0] : node;
      const line = lines[index];
      if (block?.type === "element" && line !== undefined) {
        block.properties.dataSourceLine = line;
      }
    });
  };
}

function rehypeScrollableTables() {
  return (tree: Root) => {
    visit(tree, "element", (node, index, parent) => {
      if (node.tagName !== "table" || index === undefined || !parent) {
        return;
      }

      parent.children[index] = {
        type: "element",
        tagName: "div",
        properties: {
          className: ["markdown-table-scroll"],
          dataSourceLine: node.properties.dataSourceLine,
        },
        children: [node],
      };

      return SKIP;
    });
  };
}

// Allow shiki's inline style attributes and GFM elements
const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "dataSourceLine"],
    // Shiki 코드 하이라이팅
    span: [...(defaultSchema.attributes?.span ?? []), "style", "className"],
    pre: [...(defaultSchema.attributes?.pre ?? []), "style", "className"],
    code: [...(defaultSchema.attributes?.code ?? []), "className"],
    // GFM 체크박스 (type은 checkbox만 허용)
    input: [["type", "checkbox"] as [string, string], "checked", "disabled"],
    // 외부 링크 (target은 _blank만 허용)
    a: [
      ...(defaultSchema.attributes?.a ?? []),
      ["target", "_blank"] as [string, string],
      "rel",
    ],
    // 이미지 지연 로딩
    img: [...(defaultSchema.attributes?.img ?? []), "loading", "decoding"],
    h1: [...(defaultSchema.attributes?.h1 ?? []), "id"],
    h2: [...(defaultSchema.attributes?.h2 ?? []), "id"],
    h3: [...(defaultSchema.attributes?.h3 ?? []), "id"],
  },
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "input", // GFM 체크박스
    "del", // GFM 취소선
  ],
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.src ?? []), "blob"],
  },
};

const plainProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)
  .use(rehypeCaptureSourceLines)
  .use(rehypeApplySourceLines)
  .use(rehypeExternalLinks, {
    target: "_blank",
    rel: ["noopener", "noreferrer"],
  })
  .use(rehypeNormalizeAssetImages)
  .use(rehypeLazyImages)
  .use(rehypeSlug, { prefix: HEADING_ID_PREFIX })
  .use(rehypeSanitize, sanitizeSchema)
  .use(rehypeScrollableTables)
  .use(rehypeStringify)
  .freeze();

type MarkdownProcessor = typeof plainProcessor;

let highlightedProcessorPromise: Promise<MarkdownProcessor> | null = null;

function hasCodeBlock(markdown: string): boolean {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  let hasCode = false;

  visit(tree, "code", () => {
    hasCode = true;
  });

  return hasCode;
}

async function getHighlightedProcessor(): Promise<MarkdownProcessor> {
  highlightedProcessorPromise ??= import("@shikijs/rehype").then(
    ({ default: rehypeShiki }) =>
      unified()
        .use(remarkParse)
        .use(remarkGfm)
        .use(remarkRehype)
        .use(rehypeCaptureSourceLines)
        .use(rehypeShiki, shikiOptions)
        .use(rehypeApplySourceLines)
        .use(rehypeExternalLinks, {
          target: "_blank",
          rel: ["noopener", "noreferrer"],
        })
        .use(rehypeNormalizeAssetImages)
        .use(rehypeLazyImages)
        .use(rehypeSlug, { prefix: HEADING_ID_PREFIX })
        .use(rehypeSanitize, sanitizeSchema)
        .use(rehypeScrollableTables)
        .use(rehypeStringify)
        .freeze() as MarkdownProcessor,
  );

  return highlightedProcessorPromise;
}

export async function renderMarkdown(
  md: string,
  options: { includeSourceLines?: boolean } = {},
): Promise<string> {
  const processor = hasCodeBlock(md)
    ? await getHighlightedProcessor()
    : plainProcessor;

  return String(await processor.process({ value: md, data: { ...options } }));
}

export function extractHeadings(markdown: string): TocItem[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const slugger = new GithubSlugger();
  const headings: TocItem[] = [];

  visit(tree, "heading", (node) => {
    const heading = node as { depth: number };

    if (heading.depth < 1 || heading.depth > 3) {
      return;
    }

    const text = toString(heading).trim();

    if (!text) {
      return;
    }

    headings.push({
      id: `${HEADING_ID_PREFIX}${slugger.slug(text)}`,
      text,
      level: heading.depth as TocItem["level"],
    });
  });

  return headings;
}

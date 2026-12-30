import { markdownLanguage } from "@codemirror/lang-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type {
  Definition,
  Image,
  ImageReference,
  LinkReference,
  Root,
} from "mdast";
import { toCanonicalAssetUrl } from "@shared/lib/asset-url";

/** URI scheme matching is case-insensitive; attachment IDs remain opaque strings. */
export function getPendingImageId(url: string): string | undefined {
  return /^pending-upload:/i.test(url)
    ? url.slice("pending-upload:".length)
    : undefined;
}
function imageReferenceKey(url: string) {
  const canonical = toCanonicalAssetUrl(url);
  const id = getPendingImageId(canonical);

  return id === undefined ? canonical : `pending-upload:${id}`;
}

const parser = unified().use(remarkParse).use(remarkGfm);
export interface ImageDestination {
  from: number;
  to: number;
  url: string;
  definitionId?: string;
}
interface IncompleteMarker {
  from: number;
  to: number;
  id: string;
}
interface ImageUsage {
  from: number;
  to: number;
  url: string;
  referenceId?: string;
  altTo: number;
  destination?: ImageDestination;
  titleSource: string;
}
interface ImageSourceAnalysis {
  source: string;
  destinations: ImageDestination[];
  incomplete: IncompleteMarker[];
  usages: ImageUsage[];
  sharedDefinitions: Set<string>;
}
// Source-only results are shared by preview, status, completion and submit checks.
// Bound retained documents so typing/progress never builds an unbounded text cache.
const sourceCache: ImageSourceAnalysis[] = [];

/** Stop at the matching alt bracket; never span a completed image to a later link. */
function isUnfinishedImageDestination(
  source: string,
  from: number,
  tree: ReturnType<typeof markdownLanguage.parser.parse>,
): boolean {
  for (let searchFrom = from; searchFrom >= 0; ) {
    const opener = source.lastIndexOf("![", searchFrom);
    if (opener < 0) return false;
    searchFrom = opener - 1;
    let escapes = 0;
    for (let index = opener - 1; index >= 0 && source[index] === "\\"; index--)
      escapes++;
    if (escapes % 2) continue;
    let depth = 1;
    let closeAlt = -1;
    for (let index = opener + 2; index < from; index++) {
      if (source[index] === "\\") {
        index++;
        continue;
      }
      if (source[index] === "`") {
        let node = tree.resolveInner(index, 1);
        while (node.parent && node.name !== "InlineCode") node = node.parent;
        if (node.name === "InlineCode" && node.to <= from) {
          index = node.to - 1;
          continue;
        }
      }
      if (source[index] === "[") depth++;
      if (source[index] === "]" && --depth === 0) {
        closeAlt = index;
        break;
      }
    }
    if (
      closeAlt >= 0 &&
      source[closeAlt + 1] === "(" &&
      /^\s*<?$/.test(source.slice(closeAlt + 2, from))
    )
      return true;
  }

  return false;
}

export function analyzeImageSource(source: string): ImageSourceAnalysis {
  const cached = sourceCache.find((entry) => entry.source === source);
  if (cached) return cached;
  const analysis: ImageSourceAnalysis = {
    source,
    destinations: [],
    incomplete: [],
    usages: [],
    sharedDefinitions: new Set(),
  };
  sourceCache.unshift(analysis);
  if (sourceCache.length > 2) sourceCache.pop();
  if (!source.includes("![") && !/pending-upload:/i.test(source))
    return analysis;
  const tree = markdownLanguage.parser.parse(source);
  if (/pending-upload:/i.test(source)) {
    // Only recover incomplete UUID-style tokens at a destination boundary.
    // A hexadecimal prefix alone does not identify an opaque legacy ID.
    for (const match of source.matchAll(
      /pending-upload:([a-f0-9-]+)(?=$|[\s)>])/gi,
    )) {
      const from = match.index!;
      const next = source[from + match[0].length];
      const boundary = source[from - 1] === "<" ? /[>\r\n]/ : /[ \t\r\n)]/;
      if (next && !boundary.test(next)) continue;
      let node = tree.resolveInner(from, 1);
      let excluded = false;
      for (; node.parent; node = node.parent) {
        if (
          [
            "Image",
            "Link",
            "InlineCode",
            "CodeBlock",
            "HTMLBlock",
            "HTMLTag",
            "LinkReference",
          ].includes(node.name)
        )
          excluded = true;
        if (node.name === "FencedCode") {
          if (node.getChildren("CodeMark").length > 1) excluded = true;
        }
      }
      const lineStart = source.lastIndexOf("\n", from) + 1;
      if (excluded) continue;
      const imageDestination = isUnfinishedImageDestination(source, from, tree);
      const referenceDestination = /^\s{0,3}\[[^\]]+\]:\s*<?$/.test(
        source.slice(lineStart, from),
      );
      if (imageDestination || referenceDestination) {
        analysis.incomplete.push({
          from,
          to: from + match[0].length,
          id: match[1],
        });
      }
    }
  }
  if (!source.includes("![")) return analysis;
  // remark consumes a leading BOM without accounting for it in offsets.
  const bom = source.startsWith("\uFEFF") ? 1 : 0;
  const root = parser.parse(source.slice(bom)) as Root;
  const targets: Array<Image | Definition> = [];
  const references = new Set<string>();
  const imageNodes = new Map<number, Image | ImageReference>();
  const definitions = new Map<string, Definition>();
  visit(root, (node) => {
    if (node.type === "image" || node.type === "imageReference")
      imageNodes.set(
        (node.position?.start.offset ?? -1) + bom,
        node as Image | ImageReference,
      );
    if (node.type === "image") targets.push(node as Image);
    if (node.type === "linkReference")
      analysis.sharedDefinitions.add((node as LinkReference).identifier);
    if (node.type === "imageReference")
      references.add((node as ImageReference).identifier);
    if (
      node.type === "definition" &&
      !definitions.has((node as Definition).identifier)
    ) {
      definitions.set((node as Definition).identifier, node as Definition);
    }
  });
  for (const id of references) {
    const definition = definitions.get(id);
    if (definition) targets.push(definition);
  }
  const ranges = new Map(
    targets.map((node) => [(node.position?.start.offset ?? -1) + bom, node]),
  );
  const cursor = tree.cursor();
  do {
    if (cursor.name !== "Image" && cursor.name !== "LinkReference") continue;
    const semantic = ranges.get(cursor.from);
    const token = cursor.node.getChild("URL");
    const angle = token && source[token.from] === "<" ? 1 : 0;
    const destination: ImageDestination | undefined =
      semantic && token
        ? {
            from: token.from + angle,
            to: token.to - angle,
            url: semantic.url,
            definitionId:
              semantic.type === "definition" ? semantic.identifier : undefined,
          }
        : undefined;
    if (destination) analysis.destinations.push(destination);
    if (cursor.name === "Image") {
      const image = imageNodes.get(cursor.from);
      const definition =
        image?.type === "imageReference"
          ? definitions.get(image.identifier)
          : undefined;
      const url = image?.type === "image" ? image.url : definition?.url;
      const closeAlt = cursor.node
        .getChildren("LinkMark")
        .find((mark) => source.slice(mark.from, mark.to) === "]");
      if (image && url !== undefined && closeAlt) {
        let titleSource = "";
        if (definition) {
          let node = tree.resolveInner(
            (definition.position?.start.offset ?? -1) + bom,
            1,
          );
          while (node.parent && node.name !== "LinkReference")
            node = node.parent;
          const title = node.getChild("LinkTitle");
          if (title) titleSource = source.slice(title.from, title.to);
        }
        analysis.usages.push({
          from: cursor.from,
          to: cursor.to,
          url,
          referenceId:
            image.type === "imageReference" ? image.identifier : undefined,
          altTo: closeAlt.to,
          destination,
          titleSource,
        });
      }
    }
  } while (cursor.next());
  analysis.destinations.sort((a, b) => a.from - b.from);

  return analysis;
}

/** Renderer semantics and editor URL tokens; never reserialize Markdown. */
export function imageDestinations(source: string): ImageDestination[] {
  return analyzeImageSource(source).destinations;
}

export function incompleteOwnedImageIds(
  source: string,
  ids: Iterable<string>,
): string[] {
  const owned = new Set(ids);
  if (!owned.size || !/pending-upload:/i.test(source)) return [];

  return [
    ...new Set(
      analyzeImageSource(source)
        .incomplete.filter(({ id }) => owned.has(id))
        .map(({ id }) => id),
    ),
  ];
}

/** A shared definition belongs to ordinary links too: rewrite only its image usages. */
export function imageReplacementChanges(
  source: string,
  replacement: (url: string) => string | undefined,
) {
  const analysis = analyzeImageSource(source);
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (const destination of analysis.destinations) {
    if (
      destination.definitionId &&
      analysis.sharedDefinitions.has(destination.definitionId)
    )
      continue;
    const insert = replacement(destination.url);
    if (insert !== undefined)
      changes.push({ from: destination.from, to: destination.to, insert });
  }
  for (const usage of analysis.usages) {
    if (
      !usage.referenceId ||
      !analysis.sharedDefinitions.has(usage.referenceId)
    )
      continue;
    const url = replacement(usage.url);
    if (url !== undefined)
      changes.push({
        from: usage.altTo,
        to: usage.to,
        insert: `(${url}${usage.titleSource ? ` ${usage.titleSource}` : ""})`,
      });
  }

  return changes.sort((a, b) => a.from - b.from);
}

/** Remove actual image usages, leaving reference definitions and ordinary links intact. */
export function removeImageReferences(source: string, urls: Iterable<string>) {
  const targets = new Set([...urls].map(imageReferenceKey));
  const analysis = analyzeImageSource(source);

  return [
    ...analysis.usages
      .filter(({ url }) => targets.has(imageReferenceKey(url)))
      .map(({ from, to }) => ({ from, to, insert: "" })),
    ...analysis.incomplete
      .filter(({ id }) => targets.has(`pending-upload:${id}`))
      .map(({ from, to }) => ({ from, to, insert: "" })),
  ].sort((a, b) => a.from - b.from);
}

export function replaceImageReference(
  source: string,
  expected: string,
  insert: string,
) {
  const target = imageReferenceKey(expected);

  return imageReplacementChanges(source, (url) =>
    imageReferenceKey(url) === target ? insert : undefined,
  );
}

/** Explicit recovery only changes eligible image destinations, including unfinished ones. */
export function markerEditChanges(source: string, id: string, insert: string) {
  if (!insert) return removeImageReferences(source, [`pending-upload:${id}`]);

  return [
    ...replaceImageReference(source, `pending-upload:${id}`, insert),
    ...analyzeImageSource(source)
      .incomplete.filter((marker) => marker.id === id)
      .map(({ from, to }) => ({ from, to, insert })),
  ].sort((a, b) => a.from - b.from);
}

export function replaceDestinations(
  source: string,
  changes: Array<{ from: number; to: number; insert: string }>,
): string {
  let result = source;
  for (const change of [...changes].sort((a, b) => b.from - a.from)) {
    result =
      result.slice(0, change.from) + change.insert + result.slice(change.to);
  }

  return result;
}

/** Preserve a recovered image's raw alt/title without changing a shared link definition. */
export function imageUploadTargets(source: string, expected: string) {
  const analysis = analyzeImageSource(source);

  return analysis.usages
    .filter(
      (usage) => imageReferenceKey(usage.url) === imageReferenceKey(expected),
    )
    .map((usage) => {
      const { destination } = usage;

      return {
        from: usage.from,
        to: usage.to,
        imagePrefix: destination
          ? source.slice(usage.from, destination.from)
          : `${source.slice(usage.from, usage.altTo)}(`,
        imageSuffix: destination
          ? source.slice(destination.to, usage.to)
          : `${usage.titleSource ? ` ${usage.titleSource}` : ""})`,
      };
    });
}

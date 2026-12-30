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
  usages: ImageUsage[];
  sharedDefinitions: Set<string>;
}
// Source-only results are shared by preview, status, completion and submit checks.
// Bound retained documents so typing/progress never builds an unbounded text cache.
const sourceCache: ImageSourceAnalysis[] = [];

function analyzeImageSource(source: string): ImageSourceAnalysis {
  const cached = sourceCache.find((entry) => entry.source === source);
  if (cached) return cached;
  const analysis: ImageSourceAnalysis = {
    source,
    destinations: [],
    usages: [],
    sharedDefinitions: new Set(),
  };
  sourceCache.unshift(analysis);
  if (sourceCache.length > 2) sourceCache.pop();
  if (!source.includes("![")) return analysis;
  const tree = markdownLanguage.parser.parse(source);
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

  return analysis.usages
    .filter(({ url }) => targets.has(imageReferenceKey(url)))
    .map(({ from, to }) => ({ from, to, insert: "" }))
    .sort((a, b) => a.from - b.from);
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
        replaceFrom: destination?.from ?? usage.altTo,
        replaceTo: destination?.to ?? usage.to,
        reference: destination === undefined,
        imagePrefix: destination
          ? source.slice(usage.from, destination.from)
          : `${source.slice(usage.from, usage.altTo)}(`,
        imageSuffix: destination
          ? source.slice(destination.to, usage.to)
          : `${usage.titleSource ? ` ${usage.titleSource}` : ""})`,
      };
    });
}

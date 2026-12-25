import { markdownLanguage } from "@codemirror/lang-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { Definition, Image, ImageReference, Root } from "mdast";

const parser = unified().use(remarkParse).use(remarkGfm);
export interface ImageDestination {
  from: number;
  to: number;
  url: string;
}
interface IncompleteMarker {
  from: number;
  to: number;
  id: string;
}
interface ImageSourceAnalysis {
  source: string;
  destinations: ImageDestination[];
  incomplete: IncompleteMarker[];
}
// Source-only results are shared by preview, status, completion and submit checks.
// Bound retained documents so typing/progress never builds an unbounded text cache.
const sourceCache: ImageSourceAnalysis[] = [];

export function analyzeImageSource(source: string): ImageSourceAnalysis {
  const cached = sourceCache.find((entry) => entry.source === source);
  if (cached) return cached;
  const analysis: ImageSourceAnalysis = {
    source,
    destinations: [],
    incomplete: [],
  };
  sourceCache.unshift(analysis);
  if (sourceCache.length > 2) sourceCache.pop();
  if (!source.includes("![") && !source.includes("pending-upload:"))
    return analysis;
  const tree = markdownLanguage.parser.parse(source);
  if (source.includes("pending-upload:")) {
    for (const match of source.matchAll(/pending-upload:([a-f0-9-]+)/gi)) {
      const from = match.index!;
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
      const opener = source.lastIndexOf("![", from);
      let escapes = 0;
      for (
        let index = opener - 1;
        index >= 0 && source[index] === "\\";
        index--
      )
        escapes++;
      const imageDestination =
        opener >= 0 &&
        escapes % 2 === 0 &&
        /!\[[\s\S]*\]\(\s*<?$/.test(source.slice(opener, from));
      const referenceDestination = /^\s{0,3}\[[^\]]+\]:\s*<?$/.test(
        source.slice(lineStart, from),
      );
      if (!excluded && (imageDestination || referenceDestination)) {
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
  const definitions = new Map<string, Definition>();
  visit(root, (node) => {
    if (node.type === "image") targets.push(node as Image);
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
    if (!semantic || !token) continue;
    const angle = source[token.from] === "<";
    analysis.destinations.push({
      from: token.from + (angle ? 1 : 0),
      to: token.to - (angle ? 1 : 0),
      url: semantic.url,
    });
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
  if (!owned.size || !source.includes("pending-upload:")) return [];

  return [
    ...new Set(
      analyzeImageSource(source)
        .incomplete.filter(({ id }) => owned.has(id))
        .map(({ id }) => id),
    ),
  ];
}

/** Explicit recovery/removal edits only eligible destinations, including unfinished ones. */
export function markerEditChanges(source: string, id: string, insert: string) {
  const analysis = analyzeImageSource(source);

  return [
    ...analysis.destinations.filter(
      ({ url }) => url === `pending-upload:${id}`,
    ),
    ...analysis.incomplete.filter((marker) => marker.id === id),
  ]
    .map(({ from, to }) => ({ from, to, insert }))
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

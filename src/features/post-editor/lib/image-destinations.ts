import { markdownLanguage } from "@codemirror/lang-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { Definition, Image, ImageReference, Root } from "mdast";

const parser = unified().use(remarkParse).use(remarkGfm);

/** An owned attachment may temporarily live in an unfinished fence or image. */
export function incompleteOwnedImageIds(
  source: string,
  ids: Iterable<string>,
): string[] {
  const tree = markdownLanguage.parser.parse(source);
  const retained: string[] = [];
  for (const id of ids) {
    const token = `pending-upload:${id}`;
    let index = source.indexOf(token);
    while (index !== -1) {
      let node = tree.resolveInner(index, 1);
      let excluded = false;
      let unfinishedFence = false;
      for (; node.parent; node = node.parent) {
        if (
          ["Image", "Link", "InlineCode", "LinkReference"].includes(node.name)
        )
          excluded = true;
        if (node.name === "FencedCode") {
          unfinishedFence = node.getChildren("CodeMark").length === 1;
          if (!unfinishedFence) excluded = true;
        }
      }
      const lineStart = source.lastIndexOf("\n", index) + 1;
      if (
        !excluded &&
        (unfinishedFence ||
          /!\[[^\n]*\]\(\s*<?[^)]*$/.test(source.slice(lineStart, index)))
      ) {
        retained.push(id);
        break;
      }
      index = source.indexOf(token, index + token.length);
    }
  }

  return retained;
}

export function markerEditChanges(source: string, id: string, insert: string) {
  const token = `pending-upload:${id}`;
  const destinations = imageDestinations(source).filter(
    ({ url }) => url === token,
  );
  if (destinations.length)
    return destinations.map(({ from, to }) => ({ from, to, insert }));
  if (!incompleteOwnedImageIds(source, [id]).length) return [];
  const changes = [];
  let index = source.indexOf(token);
  while (index !== -1) {
    changes.push({ from: index, to: index + token.length, insert });
    index = source.indexOf(token, index + token.length);
  }

  return changes;
}

export interface ImageDestination {
  from: number;
  to: number;
  url: string;
}

/** Semantic images from the renderer's grammar; ranges from the editor's URL tokens.
 * Only destination tokens are changed, never alt/title or serialized Markdown.
 */
export function imageDestinations(source: string): ImageDestination[] {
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
  const result: ImageDestination[] = [];
  const cursor = markdownLanguage.parser.parse(source).cursor();
  do {
    if (cursor.name !== "Image" && cursor.name !== "LinkReference") continue;
    const semantic = ranges.get(cursor.from);
    const token = cursor.node.getChild("URL");
    if (!semantic || !token) continue;
    const angle = source[token.from] === "<";
    result.push({
      from: token.from + (angle ? 1 : 0),
      to: token.to - (angle ? 1 : 0),
      url: semantic.url,
    });
  } while (cursor.next());

  return result.sort((a, b) => a.from - b.from);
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

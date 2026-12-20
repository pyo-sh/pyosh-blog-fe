import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";
import { decodeString } from "micromark-util-decode-string";
import { normalizeIdentifier } from "micromark-util-normalize-identifier";

export const PENDING_IMAGE_PREFIX = "pending-upload:";
const PENDING_IMAGE_URL = /^pending-upload:([a-f0-9-]+)$/;

interface PendingImageDestination {
  id: string;
  from: number;
  to: number;
}

interface MarkdownDestinationContext {
  type: "image" | "link" | "definition";
  label?: string;
  reference?: string;
  hasResource?: boolean;
  destination?: PendingImageDestination;
}

// The form reads the same Markdown to count images, clean up removed images,
// and resolve previews. Reuse the last parse so that typing does not parse it repeatedly.
let lastContent: string | undefined;
let lastDestinations: PendingImageDestination[] = [];

export function getPendingImageDestinations(
  content: string,
): readonly PendingImageDestination[] {
  if (content !== lastContent) {
    lastDestinations =
      content.includes("pending") || content.includes("&#")
        ? parsePendingImageDestinations(content)
        : [];
    lastContent = content;
  }

  return lastDestinations;
}

// Keep files while their placeholders remain in the source, even during incomplete Markdown edits.
export function getRetainedPendingImageIds(content: string): Set<string> {
  const ids = new Set<string>();

  for (const match of decodeString(content).matchAll(
    /pending-upload:([a-f0-9-]+)/g,
  )) {
    ids.add(match[1]);
  }

  return ids;
}

function parsePendingImageDestinations(
  content: string,
): PendingImageDestination[] {
  const events = postprocess(
    parse({ extensions: [gfm()] })
      .document()
      .write(preprocess()(content, undefined, true)),
  );
  const contexts: MarkdownDestinationContext[] = [];
  const references: Array<PendingImageDestination | string> = [];
  const definitions = new Map<string, PendingImageDestination | undefined>();

  for (const [kind, token, tokenizer] of events) {
    const { type } = token;

    if (type === "image" || type === "link" || type === "definition") {
      if (kind === "enter") {
        contexts.push({ type });
      } else {
        const context = contexts.pop()!;

        if (
          context.type === "image" &&
          !contexts.some((parent) => parent.type === "image")
        ) {
          // Nested images inside alt text are rendered as text.
          if (context.hasResource) {
            if (context.destination) {
              references.push(context.destination);
            }
          } else {
            const identifier = context.reference ?? context.label;

            if (identifier) {
              references.push(identifier);
            }
          }
        } else if (
          context.type === "definition" &&
          context.label &&
          !definitions.has(context.label)
        ) {
          // CommonMark uses the first matching definition, including non-pending ones.
          definitions.set(context.label, context.destination);
        }
      }

      continue;
    }

    const context = contexts[contexts.length - 1];

    if (kind !== "enter" || !context) {
      continue;
    }

    if (type === "resource") {
      context.hasResource = true;
    } else if (type === "labelText" || type === "definitionLabelString") {
      context.label = normalizeIdentifier(tokenizer.sliceSerialize(token));
    } else if (type === "referenceString") {
      context.reference = normalizeIdentifier(tokenizer.sliceSerialize(token));
    } else if (
      type === "resourceDestinationString" ||
      type === "definitionDestinationString"
    ) {
      const match = PENDING_IMAGE_URL.exec(
        decodeString(tokenizer.sliceSerialize(token)),
      );

      if (match) {
        context.destination = {
          id: match[1],
          from: token.start.offset,
          to: token.end.offset,
        };
      }
    }
  }

  return references.flatMap((reference) => {
    const destination =
      typeof reference === "string" ? definitions.get(reference) : reference;

    return destination ? [destination] : [];
  });
}

export function replacePendingImageDestinations(
  content: string,
  resolve: (id: string) => string | undefined,
): string {
  const destinations = new Map(
    getPendingImageDestinations(content).map((destination) => [
      destination.from,
      destination,
    ]),
  );
  const ordered = [...destinations.values()].sort(
    (first, second) => first.from - second.from,
  );
  const parts: string[] = [];
  let cursor = 0;

  for (const destination of ordered) {
    const url = resolve(destination.id);

    if (url) {
      parts.push(content.slice(cursor, destination.from), url);
      cursor = destination.to;
    }
  }

  parts.push(content.slice(cursor));

  return parts.join("");
}

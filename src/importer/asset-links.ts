export interface AssetLinkMapping {
  originalPath: string;
  reference: string;
}

type DestinationVisitor = (target: string) => string;

export function rewriteAssetReferences(markdown: string, assets: AssetLinkMapping[], linked?: Set<string>): string {
  const exact = new Map<string, string>();
  const folded = new Map<string, string | null>();
  for (const asset of assets) {
    const canonical = canonicalPath(asset.originalPath);
    exact.set(canonical, asset.reference);
    const foldedKey = canonical.toLocaleLowerCase('en-US');
    const previous = folded.get(foldedKey);
    folded.set(foldedKey, previous === undefined || previous === asset.reference ? asset.reference : null);
  }

  return mapMarkdownDestinations(markdown, (target) => {
    const canonical = canonicalPath(target);
    const match = exact.get(canonical) ?? folded.get(canonical.toLocaleLowerCase('en-US'));
    if (match) linked?.add(match);
    return match ?? target;
  });
}

export function findMissingAssetReferences(markdown: string, assetPaths: string[]): string[] {
  const available = new Set(assetPaths.map((value) => canonicalPath(value).toLocaleLowerCase('en-US')));
  const missing = new Set<string>();
  mapMarkdownDestinations(markdown, (target) => {
    const canonical = canonicalPath(target);
    if (canonical.toLocaleLowerCase('en-US').startsWith('assets/')
      && !available.has(canonical.toLocaleLowerCase('en-US'))) {
      missing.add(target);
    }
    return target;
  });
  return [...missing];
}

function mapMarkdownDestinations(markdown: string, visitor: DestinationVisitor): string {
  const parts = markdown.split(/(\r?\n)/);
  let fence: { character: string; length: number } | null = null;
  return parts.map((line) => {
    if (/^\r?\n$/.test(line)) return line;
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker?.[1]) {
      const character = marker[1][0] ?? '';
      if (!fence) fence = { character, length: marker[1].length };
      else if (fence.character === character && marker[1].length >= fence.length) fence = null;
      return line;
    }
    if (fence) return line;
    return mapOutsideInlineCode(line, (segment) => mapDestinationSyntax(segment, visitor));
  }).join('');
}

function mapOutsideInlineCode(line: string, transform: (segment: string) => string): string {
  let cursor = 0;
  let result = '';
  while (cursor < line.length) {
    const start = line.indexOf('`', cursor);
    if (start === -1) return result + transform(line.slice(cursor));
    let runLength = 1;
    while (line[start + runLength] === '`') runLength += 1;
    const marker = '`'.repeat(runLength);
    const end = line.indexOf(marker, start + runLength);
    if (end === -1) return result + transform(line.slice(cursor));
    result += transform(line.slice(cursor, start));
    result += line.slice(start, end + runLength);
    cursor = end + runLength;
  }
  return result;
}

function mapDestinationSyntax(segment: string, visitor: DestinationVisitor): string {
	let result = segment.replace(
		/(!?\[\[)([^\]\n]*)(\]\])/g,
		(_whole, prefix: string, payload: string, suffix: string) => `${prefix}${mapWikiLinkPayload(payload, visitor)}${suffix}`,
	);
	// An angle-bracketed destination may legally contain spaces AND parentheses,
	// which is exactly why a file such as "Sample Report (2000-01-01).pdf"
	// is written as ![](<...>). Matching the payload as [^)]* stopped at the
	// parenthesis inside the filename, handing mapLinkPayload a truncated path
	// that matched no asset — so the embed silently kept its textbundle-relative
	// path and pointed at a file that does not exist in the vault. Match the
	// angle-bracketed form through to its closing '>' first.
	result = result.replace(
		/(!?\[[^\]\n]*\]\()(<[^>\n]*>[^\n)]*|[^\n)]*)(\))/g,
		(_whole, prefix: string, payload: string, suffix: string) => `${prefix}${mapLinkPayload(payload, visitor)}${suffix}`,
	);
  result = result.replace(
    /^(\s*\[[^\]]+\]:\s*)(<[^>\n]+>|\S+)(.*)$/,
    (_whole, prefix: string, target: string, rest: string) => `${prefix}${mapWrappedTarget(target, visitor)}${rest}`,
  );
  // Close the attribute on the SAME quote it opened with. Terminating on either
  // quote truncated a double-quoted path at the first apostrophe it contained,
  // so src="assets/Dad's photo.png" was rewritten as far as "assets/Dad" and
  // then reported missing under that stub.
  result = result.replace(
    /(\b(?:src|href)\s*=\s*)(["'])((?:(?!\2)[^>])*)(\2)/gi,
    (_whole, prefix: string, open: string, target: string, close: string) => (
      `${prefix}${open}${visitor(target)}${close}`
    ),
  );
  // An unquoted attribute value ends at whitespace or '>'.
  result = result.replace(
    /(\b(?:src|href)\s*=\s*)([^\s"'>][^\s>]*)/gi,
    (_whole, prefix: string, target: string) => `${prefix}${visitor(target)}`,
  );
	return result;
}

/**
 * Rewrite only the destination portion of an Obsidian wikilink/embed. The
 * visible alias belongs to the manuscript, so preserve it byte-for-byte.
 */
function mapWikiLinkPayload(payload: string, visitor: DestinationVisitor): string {
	// A wikilink destination ends at the alias, but also at a heading or block
	// subpath. Ulysses exports PDFs as ![[…]] and readers add "#page=", so
	// rewriting the whole payload turned a working embed into a broken one.
	const aliasStart = firstIndexOfAny(payload, ['|', '#', '^']);
	const destination = aliasStart === -1 ? payload : payload.slice(0, aliasStart);
	const alias = aliasStart === -1 ? '' : payload.slice(aliasStart);
	const leading = destination.match(/^\s*/)?.[0] ?? '';
	const trailing = destination.match(/\s*$/)?.[0] ?? '';
	const target = destination.slice(leading.length, destination.length - trailing.length);
	if (!target) return payload;
	return `${leading}${visitor(target)}${trailing}${alias}`;
}

function mapLinkPayload(payload: string, visitor: DestinationVisitor): string {
  const leading = payload.match(/^\s*/)?.[0] ?? '';
  const trailing = payload.match(/\s*$/)?.[0] ?? '';
  const content = payload.slice(leading.length, payload.length - trailing.length);
  if (!content) return payload;
  if (content.startsWith('<')) {
    const close = content.indexOf('>');
    if (close !== -1) {
      const target = content.slice(1, close);
      return `${leading}<${visitor(target)}>${content.slice(close + 1)}${trailing}`;
    }
  }

  const wholeMapped = visitor(content);
  if (wholeMapped !== content) return `${leading}${wrapBareDestination(content, wholeMapped)}${trailing}`;
  const token = content.match(/^(\S+)([\s\S]*)$/);
  if (!token?.[1]) return payload;
  const tokenMapped = visitor(token[1]);
  return `${leading}${wrapBareDestination(token[1], tokenMapped)}${token[2] ?? ''}${trailing}`;
}

/**
 * A bare destination ends at the first space or unbalanced parenthesis, so a
 * vault path containing either has to be wrapped once it is substituted in.
 * Percent-encoding is not enough on its own: it leaves `(` and `)` untouched,
 * and that is the character which closes the link.
 *
 * Only a destination this function actually replaced is wrapped. A link the
 * rewriter left alone is the author's text — including one whose URL contains
 * parentheses, which the outer match may have handed over truncated.
 */
function wrapBareDestination(original: string, reference: string): string {
	if (reference === original) return reference;
	if (!/[\s()]/.test(reference)) return reference;
	return `<${reference}>`;
}

/** Index of whichever of `characters` appears first, or -1 if none do. */
function firstIndexOfAny(value: string, characters: string[]): number {
	let found = -1;
	for (const character of characters) {
		const at = value.indexOf(character);
		if (at !== -1 && (found === -1 || at < found)) found = at;
	}
	return found;
}

function mapWrappedTarget(target: string, visitor: DestinationVisitor): string {
  if (target.startsWith('<') && target.endsWith('>')) return `<${visitor(target.slice(1, -1))}>`;
  return visitor(target);
}

function canonicalPath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .split('/')
    .map((segment) => decodeSegment(segment).normalize('NFC'))
    .join('/');
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

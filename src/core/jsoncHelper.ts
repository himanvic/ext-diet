/**
 * Comment-preserving JSONC parser and updater for `.vscode/extensions.json`.
 * Zero runtime dependencies and zero `vscode` imports.
 */

interface Token {
  type: 'lbrace' | 'rbrace' | 'lbracket' | 'rbracket' | 'colon' | 'comma' | 'string' | 'other';
  start: number;
  end: number;
  value?: string;
}

/**
 * Strips `//` and `/* ... *\/` comments and trailing commas strictly outside
 * string literals so string values containing `, ]` or `//` are never corrupted.
 */
export function stripJsoncToJson(text: string): string {
  let out = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '"') {
      out += ch;
      i += 1;
      let escaped = false;
      while (i < len) {
        const sc = text[i];
        out += sc;
        i += 1;
        if (escaped) {
          escaped = false;
        } else if (sc === '\\') {
          escaped = true;
        } else if (sc === '"') {
          break;
        }
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && text[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === ',') {
      // Look ahead past whitespace and comments for closing `}` or `]`.
      let j = i + 1;
      while (j < len) {
        const c = text[j];
        const cn = text[j + 1];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
          j += 1;
        } else if (c === '/' && cn === '/') {
          j += 2;
          while (j < len && text[j] !== '\n') {
            j += 1;
          }
        } else if (c === '/' && cn === '*') {
          j += 2;
          while (j < len && !(text[j] === '*' && text[j + 1] === '/')) {
            j += 1;
          }
          j += 2;
        } else {
          break;
        }
      }
      if (text[j] === '}' || text[j] === ']') {
        i += 1;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function parseJsoncObject(text: string): Record<string, unknown> | null {
  const cleaned = stripJsoncToJson(text).trim();
  if (!cleaned) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function tokenizeJsonc(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && text[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === '"') {
      const start = i;
      i += 1;
      let escaped = false;
      while (i < len) {
        const sc = text[i];
        i += 1;
        if (escaped) {
          escaped = false;
        } else if (sc === '\\') {
          escaped = true;
        } else if (sc === '"') {
          break;
        }
      }
      let value: string | undefined;
      try {
        value = JSON.parse(text.slice(start, i)) as string;
      } catch {
        value = undefined;
      }
      tokens.push({ type: 'string', start, end: i, value });
      continue;
    }

    if (ch === '{') {
      tokens.push({ type: 'lbrace', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '}') {
      tokens.push({ type: 'rbrace', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'lbracket', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'rbracket', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    const start = i;
    while (
      i < len &&
      !/[\s{}\[\]:,"\/]/.test(text[i])
    ) {
      i += 1;
    }
    if (i === start) {
      i += 1;
    }
    tokens.push({ type: 'other', start, end: i });
  }

  return tokens;
}

function detectIndent(text: string): string {
  const match = text.match(/^( +|\t+)/m);
  if (match && match[1]) {
    return match[1];
  }
  return '  ';
}

function detectEol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * Surgically inserts new IDs into `unwantedRecommendations` inside a JSONC
 * document while preserving all existing comments, key order, and formatting.
 * Returns `null` if the document is not a valid JSONC object.
 */
export function addUnwantedRecommendationsPreservingComments(
  text: string,
  idsToAdd: readonly string[],
): { updatedText: string; added: string[] } | null {
  const parsed = parseJsoncObject(text);
  if (!parsed) {
    return null;
  }

  const existingSet = new Set<string>(
    Array.isArray(parsed.unwantedRecommendations)
      ? parsed.unwantedRecommendations
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.toLowerCase())
      : [],
  );

  const added: string[] = [];
  for (const rawId of idsToAdd) {
    const id = rawId.trim();
    if (!id) {
      continue;
    }
    const lower = id.toLowerCase();
    if (!existingSet.has(lower)) {
      existingSet.add(lower);
      added.push(id);
    }
  }

  if (added.length === 0) {
    return { updatedText: text, added: [] };
  }

  const eol = detectEol(text);
  const indent = detectIndent(text);
  const trimmed = text.trim();

  if (!trimmed) {
    const items = added.map((id) => `${indent}${indent}${JSON.stringify(id)}`).join(`,${eol}`);
    return {
      updatedText: `{${eol}${indent}"unwantedRecommendations": [${eol}${items}${eol}${indent}]${eol}}${eol}`,
      added,
    };
  }

  const tokens = tokenizeJsonc(text);
  let rootLBraceIdx = -1;
  let rootRBraceIdx = -1;
  let depth = 0;

  for (let t = 0; t < tokens.length; t += 1) {
    const tok = tokens[t];
    if (tok.type === 'lbrace') {
      if (depth === 0 && rootLBraceIdx === -1) {
        rootLBraceIdx = t;
      }
      depth += 1;
    } else if (tok.type === 'rbrace') {
      depth -= 1;
      if (depth === 0 && rootLBraceIdx !== -1) {
        rootRBraceIdx = t;
        break;
      }
    }
  }

  if (rootLBraceIdx === -1 || rootRBraceIdx === -1) {
    return null;
  }

  // Search top-level keys inside the root object.
  let propKeyIdx = -1;
  let propArrayStartIdx = -1;
  let propArrayEndIdx = -1;
  depth = 0;

  for (let t = rootLBraceIdx + 1; t < rootRBraceIdx; t += 1) {
    const tok = tokens[t];
    if (tok.type === 'lbrace' || tok.type === 'lbracket') {
      depth += 1;
      continue;
    }
    if (tok.type === 'rbrace' || tok.type === 'rbracket') {
      depth -= 1;
      continue;
    }

    if (
      depth === 0 &&
      tok.type === 'string' &&
      tok.value === 'unwantedRecommendations' &&
      tokens[t + 1]?.type === 'colon'
    ) {
      propKeyIdx = t;
      const valTok = tokens[t + 2];
      if (valTok && valTok.type === 'lbracket') {
        propArrayStartIdx = t + 2;
        let arrDepth = 0;
        for (let k = propArrayStartIdx; k < rootRBraceIdx; k += 1) {
          const at = tokens[k];
          if (at.type === 'lbracket' || at.type === 'lbrace') {
            arrDepth += 1;
          } else if (at.type === 'rbracket' || at.type === 'rbrace') {
            arrDepth -= 1;
            if (arrDepth === 0) {
              propArrayEndIdx = k;
              break;
            }
          }
        }
      }
      break;
    }
  }

  // Case 1: Existing `unwantedRecommendations` array — insert cleanly before its `]`.
  if (propArrayStartIdx !== -1 && propArrayEndIdx !== -1) {
    const closeBracket = tokens[propArrayEndIdx];
    const hasElements = propArrayEndIdx > propArrayStartIdx + 1;
    const prevTok = hasElements ? tokens[propArrayEndIdx - 1] : null;
    const hasTrailingComma = prevTok?.type === 'comma';

    const newLines = added.map((id) => `${indent}${indent}${JSON.stringify(id)}`).join(`,${eol}`);

    if (!hasElements) {
      const replacement = `${eol}${newLines}${eol}${indent}`;
      return {
        updatedText:
          text.slice(0, tokens[propArrayStartIdx].end) +
          replacement +
          text.slice(closeBracket.start),
        added,
      };
    }

    const insertPos = prevTok!.end;
    const prefix = hasTrailingComma ? '' : ',';
    const insertion = `${prefix}${eol}${newLines}`;
    const updatedText =
      text.slice(0, insertPos) + insertion + text.slice(insertPos);

    return { updatedText, added };
  }

  // Case 2: Key exists but is not an array — replace the malformed value via fallback object rewrite.
  if (propKeyIdx !== -1) {
    return null;
  }

  // Case 3: No `unwantedRecommendations` key — insert property cleanly before root `}`.
  const rootClose = tokens[rootRBraceIdx];
  const hasProps = rootRBraceIdx > rootLBraceIdx + 1;
  const lastPropTok = hasProps ? tokens[rootRBraceIdx - 1] : null;
  const hasTrailingComma = lastPropTok?.type === 'comma';

  const items = added.map((id) => `${indent}${indent}${JSON.stringify(id)}`).join(`,${eol}`);
  const propertyBlock = `${indent}"unwantedRecommendations": [${eol}${items}${eol}${indent}]`;

  if (!hasProps) {
    return {
      updatedText:
        text.slice(0, tokens[rootLBraceIdx].end) +
        `${eol}${propertyBlock}${eol}` +
        text.slice(rootClose.start),
      added,
    };
  }

  const insertPos = lastPropTok!.end;
  const prefix = hasTrailingComma ? '' : ',';
  const insertion = `${prefix}${eol}${propertyBlock}`;
  return {
    updatedText: text.slice(0, insertPos) + insertion + text.slice(insertPos),
    added,
  };
}

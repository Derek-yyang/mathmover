/** Browser-safe command whitelist indexing. File loading lives in whitelist.ts. */

export interface RawWhitelist {
  constructors: Record<string, string[]>;
  attributes: string[];
  globals: string[];
  aliases?: Record<string, string>;
  expression_functions?: string[] | Record<string, unknown>;
}

export interface WhitelistNames {
  '2d': string[];
  '3d': string[];
  attributes: string[];
  globals: string[];
}

export interface Whitelist {
  names: WhitelistNames;
  /** All legal command names in lower case, including aliases. */
  knownLower: Set<string>;
}

/** Canonical display name: aliases map to their target in one step. */
function canonical(display: string, aliases: Record<string, string>): string {
  return aliases[display] ?? display;
}

export function createWhitelist(raw: RawWhitelist): Whitelist {
  const aliases = raw.aliases ?? {};
  const dedupeSort = (names: string[]): string[] => {
    const byLower = new Map<string, string>();
    for (const name of names) {
      const value = canonical(name, aliases);
      const lower = value.toLowerCase();
      if (!byLower.has(lower)) byLower.set(lower, value);
    }
    return [...byLower.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, value]) => value);
  };

  const only3d = new Set(
    (raw.constructors['3d'] ?? []).filter((name) => !(raw.constructors['2d'] ?? []).includes(name)),
  );
  const names: WhitelistNames = {
    '2d': dedupeSort((raw.constructors['2d'] ?? []).filter((name) => !only3d.has(name))),
    '3d': dedupeSort([...(raw.constructors['3d'] ?? []), ...only3d]),
    attributes: dedupeSort(raw.attributes ?? []),
    globals: dedupeSort(raw.globals ?? []),
  };

  const knownLower = new Set<string>();
  for (const list of [names['2d'], names['3d'], names.attributes, names.globals]) {
    for (const name of list) knownLower.add(name.toLowerCase());
  }
  for (const [from, to] of Object.entries(aliases)) {
    knownLower.add(from.toLowerCase());
    knownLower.add(to.toLowerCase());
  }
  const expressionFunctions = raw.expression_functions;
  if (Array.isArray(expressionFunctions)) {
    for (const name of expressionFunctions) knownLower.add(String(name).toLowerCase());
  } else if (expressionFunctions && typeof expressionFunctions === 'object') {
    for (const name of Object.keys(expressionFunctions)) knownLower.add(name.toLowerCase());
  }

  return { names, knownLower };
}

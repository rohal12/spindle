// Node's asynchronous module hooks run in a separate thread. This file stays
// JavaScript so source checkouts and the published package can both load it
// directly, without a transpiler or experimental VM-module flags.
import { readFile } from 'node:fs/promises';
import { MIMEType } from 'node:util';
import { parse } from 'acorn';

// Node uses the same hook for import.meta.resolve() and an actual import.
// Tag URL-only requests so they share the import map without loading modules.
// Encode the loader instance URL as hex before embedding it in module source.
const loaderInstance = Buffer.from(import.meta.url).toString('hex');
const resolveOnlyPrefix = `spindle:resolve:${loaderInstance}:`;
const installMetaResolve = `import.meta.resolve = ((resolve) => (specifier) => resolve("${resolveOnlyPrefix}" + \`\${specifier}\`))(import.meta.resolve);`;

/** @param {string} source @param {string} [base] */
function initializeMeta(source, base) {
  const hashbang = /^#![^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)/.exec(
    source,
  )?.[0];
  const assignment = base ? `import.meta.url = ${JSON.stringify(base)};` : '';
  const start = hashbang?.length ?? 0;
  const separator = hashbang && start === source.length ? '\n' : '';
  return `${source.slice(0, start)}${separator}${assignment}${installMetaResolve}${source.slice(start)}`;
}

/** @type {Map<string, { source: string, base: string }>} */
const inline = new Map();
/** @type {Set<string>} */
const authored = new Set();
/** @typedef {Map<string, string | null>} SpecifierMap */
/** @type {{ imports: SpecifierMap, scopes: Map<string, SpecifierMap>, resolved: Map<string, Set<string>> }} */
const { imports, scopes, resolved } = {
  imports: new Map(),
  scopes: new Map(),
  resolved: new Map(),
};

/** @param {import('node:worker_threads').MessagePort} port */
export function initialize(port) {
  port.on('message', async ({ update, reply }) => {
    try {
      if ('prepare' in update) await prepareGraph(update.prepare, new Set());
      else if ('importMap' in update)
        mergeImportMap(update.importMap, update.base);
      else {
        authored.add(update.url);
        if (update.inline) inline.set(update.url, update.inline);
      }
      reply.postMessage(null);
    } catch (error) {
      reply.postMessage(error);
    } finally {
      reply.close();
    }
  });
  port.unref();
}

/** @param {string} specifier @param {string} base */
function urlLike(specifier, base) {
  return /^(?:\.{1,2}\/|\/)/.test(specifier)
    ? URL.parse(specifier, base)
    : URL.parse(specifier);
}

/** @param {string} scope @param {string} base */
function inScope(scope, base) {
  return scope === base || (scope.endsWith('/') && base.startsWith(scope));
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {string} source @param {string} base */
function mergeImportMap(source, base) {
  let map;
  try {
    map = JSON.parse(source);
  } catch {
    return;
  }
  if (
    !isRecord(map) ||
    ('imports' in map && !isRecord(map.imports)) ||
    ('scopes' in map && !isRecord(map.scopes))
  )
    return;
  if (map.imports) mergeSpecifiers(imports, map.imports, base);
  for (const [key, entries] of Object.entries(map.scopes ?? {})) {
    const scope = URL.parse(key, base)?.href;
    if (scope === undefined || !isRecord(entries)) continue;
    const rules = scopes.get(scope) ?? new Map();
    scopes.set(scope, rules);
    mergeSpecifiers(rules, entries, base, scope);
  }
}

/** @param {SpecifierMap} map @param {Record<string, unknown>} entries @param {string} base @param {string} [scope] */
function mergeSpecifiers(map, entries, base, scope) {
  const normalized = new Map();
  for (const [key, value] of Object.entries(entries)) {
    if (!key) continue;
    const name = urlLike(key, base)?.href ?? key;
    const address = typeof value === 'string' && urlLike(value, base)?.href;
    normalized.set(
      name,
      address && (!name.endsWith('/') || address.endsWith('/'))
        ? address
        : null,
    );
  }
  for (const [name, address] of normalized) {
    if (map.has(name)) continue;
    const alreadyResolved = Array.from(resolved).some(
      ([referrer, names]) =>
        (!scope || inScope(scope, referrer)) &&
        (names.has(name) ||
          (name.endsWith('/') &&
            Array.from(names).some((existing) => existing.startsWith(name)))),
    );
    if (!alreadyResolved) map.set(name, address);
  }
}

/** @param {SpecifierMap} map @param {string} name @param {boolean} allowPrefix */
function remap(map, name, allowPrefix) {
  let match = map.has(name) ? name : undefined;
  if (match === undefined && allowPrefix) {
    for (const key of map.keys()) {
      if (
        key.endsWith('/') &&
        name.startsWith(key) &&
        (!match || key.length > match.length)
      )
        match = key;
    }
  }
  if (match === undefined) return undefined;
  const address = map.get(match);
  const url =
    match === name || !address
      ? address
      : URL.parse(name.slice(match.length), address)?.href;
  if (!url || !url.startsWith(address))
    throw new TypeError(`spindle: Import map blocks ${name}`);
  return url;
}

/** @param {string} name @param {string} base @param {boolean} allowPrefix */
function mappedSpecifier(name, base, allowPrefix) {
  const applicable = Array.from(scopes.keys()).filter((scope) =>
    inScope(scope, base),
  );
  applicable.sort((a, b) => b.length - a.length);
  for (const scope of applicable) {
    const url = remap(scopes.get(scope), name, allowPrefix);
    if (url !== undefined) return url;
  }
  return remap(imports, name, allowPrefix);
}

// JavaScript MIME type essences accepted for browser modules.
const javascriptMimes = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript',
]);

/** @param {string | null} contentType */
function moduleFormat(contentType) {
  if (!contentType) return undefined;
  let mime;
  try {
    mime = new MIMEType(contentType);
  } catch {
    return undefined;
  }
  if (javascriptMimes.has(mime.essence)) return 'javascript';
  if (
    mime.essence === 'application/json' ||
    mime.essence === 'text/json' ||
    mime.subtype.endsWith('+json')
  )
    return 'json';
}

/** @type {Map<string, Promise<{ url: string, source: string, contentType: string | null }>>} */
const fetched = new Map();

/** @param {string} url */
function fetchModule(url) {
  let pending = fetched.get(url);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(url);
      if (!response.ok)
        throw new Error(
          `spindle: Could not load head module ${url}: ${response.status}`,
        );
      // A redirected module's imports are relative to its final URL.
      const finalUrl = new URL(response.url);
      if (!finalUrl.hash) finalUrl.hash = new URL(url).hash;
      const result = {
        url: finalUrl.href,
        source: await response.text(),
        contentType: response.headers.get('content-type'),
      };
      fetched.set(result.url, Promise.resolve(result));
      return result;
    })();
    fetched.set(url, pending);
  }
  return pending;
}

/** @param {string} specifier @param {string} parent */
function storySpecifier(specifier, parent) {
  const base = inline.get(parent)?.base ?? parent;
  const absolute = urlLike(specifier, base);
  const name = absolute?.href ?? specifier;
  const allowPrefix =
    !absolute || /^(?:https?|file|ftp|wss?):$/.test(absolute.protocol);
  const mapped = mappedSpecifier(name, base, allowPrefix);
  const names = resolved.get(base) ?? new Set();
  names.add(name);
  resolved.set(base, names);
  return {
    url: mapped ?? name,
    browserDependency: mapped !== undefined || absolute !== null,
  };
}

/** Prime the HTTP cache off-thread. Recent Node versions link ESM synchronously. */
async function prepareGraph(url, seen) {
  if (seen.has(url)) return;
  seen.add(url);
  let source = inline.get(url)?.source;
  if (source === undefined) {
    if (/^https?:/i.test(url)) {
      const module = await fetchModule(url);
      if (moduleFormat(module.contentType) !== 'javascript') return;
      source = module.source;
      url = module.url;
    } else if (url.startsWith('file:'))
      source = await readFile(new URL(url), 'utf8');
    else if (url.startsWith('data:')) source = await (await fetch(url)).text();
    else return;
  }
  let body;
  try {
    body = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body;
  } catch {
    // The native loader validates syntax and reports errors in the correct realm.
    return;
  }
  await Promise.all(
    body.map((node) => {
      if (
        (node.type === 'ImportDeclaration' ||
          node.type === 'ExportNamedDeclaration' ||
          node.type === 'ExportAllDeclaration') &&
        node.source
      ) {
        const entry = storySpecifier(node.source.value, url);
        if (!entry.browserDependency) return;
        const json = node.attributes?.some(
          ({ key, value }) =>
            (key.type === 'Identifier' ? key.name : key.value) === 'type' &&
            value.value === 'json',
        );
        if (json) {
          // Cache HTTP JSON for the loader without parsing it as JavaScript.
          if (/^https?:/i.test(entry.url)) return fetchModule(entry.url);
          return;
        }
        return prepareGraph(entry.url, seen);
      }
    }),
  );
}

/**
 * @param {string} specifier
 * @param {import('node:module').ResolveHookContext} context
 * @param {Parameters<import('node:module').ResolveHook>[2]} nextResolve
 */
export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL;
  const fromStory = parent !== undefined && authored.has(parent);
  if (fromStory && specifier.startsWith(resolveOnlyPrefix)) {
    const { url, browserDependency } = storySpecifier(
      specifier.slice(resolveOnlyPrefix.length),
      parent,
    );
    if (browserDependency) return { url, shortCircuit: true };
    return nextResolve(url, context);
  }
  const { url, browserDependency } = fromStory
    ? storySpecifier(specifier, parent)
    : { url: specifier, browserDependency: false };
  if ((fromStory || authored.has(url)) && /^https?:/i.test(url)) {
    const module = await fetchModule(new URL(url).href);
    authored.add(module.url);
    return { url: module.url, shortCircuit: true };
  }
  const result = await nextResolve(url, context);
  if (browserDependency || authored.has(url)) authored.add(result.url);
  return result;
}

/**
 * @param {string} url
 * @param {import('node:module').LoadHookContext} context
 * @param {Parameters<import('node:module').LoadHook>[2]} nextLoad
 */
export async function load(url, context, nextLoad) {
  const entry = inline.get(url);
  if (entry) {
    return {
      format: 'module',
      source: initializeMeta(entry.source, entry.base),
      shortCircuit: true,
    };
  }
  if (authored.has(url) && /^https?:/i.test(url)) {
    const module = await fetchModule(url);
    const type =
      context.importAttributes.type === 'json' ? 'json' : 'javascript';
    if (moduleFormat(module.contentType) !== type)
      throw new TypeError(
        `spindle: Invalid MIME type for ${type} module ${url}: ${module.contentType ?? '(missing)'}`,
      );
    const mime = type === 'json' ? 'application/json' : 'text/javascript';
    // Use Node's loader to validate import attributes and select the native
    // translator. Keep the HTTP URL for import.meta.url and diagnostics.
    const loaded = await nextLoad(
      `data:${mime},${encodeURIComponent(type === 'javascript' ? initializeMeta(module.source) : module.source)}`,
      context,
    );
    return {
      ...loaded,
      responseURL: url,
    };
  }
  // Local browser scripts are modules independently of Node's package type
  // and syntax detection. Keep Node's translator for explicit JSON imports
  // and for host packages that entered through a bare specifier.
  const localJavaScript =
    authored.has(url) &&
    url.startsWith('file:') &&
    /\.(?:[cm]?js)$/i.test(new URL(url).pathname) &&
    context.importAttributes.type !== 'json';
  const loaded = await nextLoad(
    url,
    localJavaScript ? { ...context, format: 'module' } : context,
  );
  if (
    authored.has(url) &&
    loaded.format === 'module' &&
    loaded.source != null
  ) {
    const source =
      typeof loaded.source === 'string'
        ? loaded.source
        : Buffer.from(loaded.source).toString('utf8');
    return { ...loaded, source: initializeMeta(source) };
  }
  return loaded;
}

// Node's asynchronous module hooks run in a separate thread. This file stays
// JavaScript so source checkouts and the published package can both load it
// directly, without a transpiler or experimental VM-module flags.

/** @type {Map<string, { source: string, base: string, url: string }>} */
let inline = new Map();
let fetchHttp = false;
/** @type {Map<string, Promise<{ url: string, source: string }>>} */
const fetched = new Map();

/** @param {{ inline: [string, { source: string, base: string, url: string }][], fetchHttp: boolean }} data */
export function initialize(data) {
  inline = new Map(data.inline);
  fetchHttp = data.fetchHttp;
}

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
      const result = { url: finalUrl.href, source: await response.text() };
      fetched.set(result.url, Promise.resolve(result));
      return result;
    })();
    fetched.set(url, pending);
  }
  return pending;
}

/**
 * @param {string} specifier
 * @param {import('node:module').ResolveHookContext} context
 * @param {Parameters<import('node:module').ResolveHook>[2]} nextResolve
 */
export async function resolve(specifier, context, nextResolve) {
  const base =
    (context.parentURL && inline.get(context.parentURL)?.base) ||
    context.parentURL;
  const relative = /^(?:\.{1,2}\/|\/)/.test(specifier);
  const url = relative && base ? new URL(specifier, base).href : specifier;
  if (fetchHttp && /^https?:/i.test(url)) {
    const module = await fetchModule(new URL(url).href);
    return { url: module.url, shortCircuit: true };
  }
  // In particular, leave file:, data:, node: and package imports with Node.
  // Inline modules have data URLs, but resolve dependencies against `base`.
  return nextResolve(url, context);
}

/**
 * @param {string} url
 * @param {import('node:module').LoadHookContext} context
 * @param {Parameters<import('node:module').LoadHook>[2]} nextLoad
 */
export async function load(url, context, nextLoad) {
  const entry = inline.get(url);
  if (entry) {
    const hashbang =
      /^#![^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)/.exec(
        entry.source,
      )?.[0];
    const assignment = `import.meta.url = ${JSON.stringify(entry.url)};\n`;
    return {
      format: 'module',
      source: hashbang
        ? `${hashbang}${hashbang.length === entry.source.length ? '\n' : ''}${assignment}${entry.source.slice(hashbang.length)}`
        : assignment + entry.source,
      shortCircuit: true,
    };
  }
  if (fetchHttp && /^https?:/i.test(url)) {
    const module = await fetchModule(url);
    const mime =
      context.importAttributes.type === 'json'
        ? 'application/json'
        : 'text/javascript';
    // Use Node's loader to validate import attributes and select the native
    // translator. Keep the HTTP URL for import.meta.url and diagnostics.
    const loaded = await nextLoad(
      `data:${mime},${encodeURIComponent(module.source)}`,
      context,
    );
    return {
      ...loaded,
      responseURL: url,
    };
  }
  return nextLoad(url, context);
}

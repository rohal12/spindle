import { readFile } from 'node:fs/promises';

/** An author asset and the URL its relative references resolve against. */
export async function readHeadAsset(url: URL, kind: 'script' | 'stylesheet') {
  if (url.protocol === 'file:')
    return { source: await readFile(url, 'utf8'), url };
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(
      `spindle: Could not load head ${kind} ${url.href}: ${response.status}`,
    );
  return {
    source: await response.text(),
    url: response.url ? new URL(response.url) : url,
  };
}

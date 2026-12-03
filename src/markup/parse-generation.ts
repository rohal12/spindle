/** Parsed trees depend on the effective macro/widget parsing contracts. */
let generation = 0;

export function parseGeneration(): number {
  return generation;
}

export function invalidateParsedMarkup(): void {
  generation++;
}

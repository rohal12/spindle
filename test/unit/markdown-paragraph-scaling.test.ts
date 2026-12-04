import { expect, it } from 'vitest';
import { formatPassage } from '../../src/tooling';
import { LINEAR_TIMEOUT } from '../support/linear-time';

it(
  'bounds formatting scans when a later paragraph closes HTML (#824)',
  async () => {
    async function measure(n: number) {
      const source = 'a ' + '<?'.repeat(n) + '\n\n?>\n\n```\nx\n```';
      const start = performance.now();
      const formatted = await formatPassage(source);
      const elapsed = performance.now() - start;
      expect(formatted).toContain('<?'.repeat(n));
      expect(formatted).toContain('```\nx\n```');
      return elapsed;
    }
    let small = Infinity;
    let large = Infinity;
    for (let round = 0; round < 5; round++) {
      small = Math.min(small, await measure(250));
      large = Math.min(large, await measure(2000));
    }
    expect(large).toBeLessThan(Math.max(small, 0.5) * 24);
  },
  LINEAR_TIMEOUT,
);

// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('refreshes mount-time locals for same-description symbols and callbacks (#820)', async () => {
  const cases = [
    ['symbol', 'Symbol("key")', 'Symbol("key")', '@item'],
    ['callback', '() => 1', '() => 2', '@item'],
    [
      'nested-symbol',
      '{ value: Symbol("key") }',
      '{ value: Symbol("key") }',
      '@item.value',
    ],
    [
      'nested-callback',
      '{ value: () => 1 }',
      '{ value: () => 2 }',
      '@item.value',
    ],
  ];
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$n = 0',
      StoryTransients: cases
        .map(([, initial], i) => `%items${i} = [${initial}]`)
        .join('\n'),
      Start: cases
        .map(
          ([kind, , replacement, read], i) => `
{for @item of %items${i}}
{set @copied = ${read}}
<span id="${kind}">{print @copied === ${read}}{if typeof @copied === "function"} / {print @copied()} / {print (${read})()}{/if}</span>
{/for}
{button "Change ${kind}"}{set %items${i} = [${replacement}]}{/button}`,
        )
        .join('\n'),
    }),
  });
  for (const [kind] of cases) {
    const row = document.getElementById(kind!)!;
    expect(row.textContent).toBe(
      kind!.includes('callback') ? 'true / 1 / 1' : 'true',
    );
    Story.set('n', 1);
    await Story.waitForActions();
    expect(document.getElementById(kind!)).toBe(row);
    await Story.step(
      Story.getActions().find((a) => a.label === `Change ${kind}`)!.id,
    );
    expect(document.getElementById(kind!)).not.toBe(row);
    expect(document.getElementById(kind!)?.textContent).toBe(
      kind!.includes('callback') ? 'true / 2 / 2' : 'true',
    );
    expect(Story.observe().errors).toEqual([]);
  }
});

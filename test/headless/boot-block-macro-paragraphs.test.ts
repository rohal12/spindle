// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('renders the paragraphs of block macros beside the others (#982)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$on = true',
      Start:
        '{set $on = true}\n\nSay {if $on}more{/if} now.\n\n{if !$on}A.{/if} {if !$on}B.{/if}\n\n{if $on}\nOne.\n\nTwo.\n{/if}\n\nAfter.',
    }),
  });
  await Story.waitForActions();
  const passage = document.querySelector('.passage')!;
  expect(
    Array.from(passage.children, (el) => [
      el.localName,
      el.textContent!.trim(),
    ]),
  ).toEqual([
    ['p', 'Say more now.'],
    ['p', 'One.'],
    ['p', 'Two.'],
    ['p', 'After.'],
  ]);
  expect(passage.querySelector('p p')).toBeNull();
});

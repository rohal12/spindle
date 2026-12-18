// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('shares typewriter prefixes across observation text, errors, and actions (#883)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      Start:
        '{type 1000000ms}' +
        '<span class="error">a</span>{button "B"}{/button}'.repeat(300) +
        '{/type}',
    }),
  });
  await Story.waitForActions();
  const typed = document.querySelector('[data-type-revealed]')!;
  typed.setAttribute('data-type-revealed', '600');
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'textContent',
  )!.get!;
  let reads = 0;
  const spy = vi
    .spyOn(Element.prototype, 'textContent', 'get')
    .mockImplementation(function (this: Element) {
      reads++;
      return original.call(this);
    });
  try {
    const seen = Story.observe();
    expect(seen.text).toBe('aB'.repeat(300));
    expect(seen.errors).toEqual(Array(300).fill('a'));
    expect(seen.actions).toHaveLength(300);
    expect(reads).toBeLessThan(300 * 30);

    typed.prepend(document.createTextNode('XX'));
    typed.setAttribute('data-type-revealed', '3');
    const changed = Story.observe();
    expect(changed.text).toBe('XXa');
    expect(changed.errors).toEqual(['a']);
    expect(changed.actions).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

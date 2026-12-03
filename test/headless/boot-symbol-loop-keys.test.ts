// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('remounts transient rows after external symbol edits (#814)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      StoryTransients: '%items = [{ [Symbol.for("score")]: 1 }]',
      Start: `
{for @item of %items}
{set @copied = String(@item[Symbol.for("score")])}
<span id="row">{@copied} / {print String(@item[Symbol.for("score")])}</span>
{/for}
{button "Update"}{set %items[0][Symbol.for("score")] = 2}{/button}
{button "Delete"}{do}delete %items[0][Symbol.for("score")]{/do}{/button}
{button "Add"}{set %items[0][Symbol.for("score")] = 3}{/button}`,
    }),
  });
  expect(document.querySelector('#row')?.textContent).toBe('1 / 1');
  for (const [label, expected] of [
    ['Update', '2 / 2'],
    ['Delete', 'undefined / undefined'],
    ['Add', '3 / 3'],
  ]) {
    await Story.waitForActions();
    Story.performAction(Story.getActions().find((a) => a.label === label)!.id);
    await Story.waitForActions();
    expect(document.querySelector('#row')?.textContent).toBe(expected);
    expect(Story.observe().errors).toEqual([]);
  }
});

// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('boots standalone builtins claimed as custom companions (#853)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      StoryInit: `{do}Story.defineMacro({ name: 'panel853', block: true, subMacros: ['print'], render(props, ctx) { return ctx.h('div', null, props.branches.map(branch => ctx.h('span', null, branch.rawArgs, ctx.renderNodes(branch.children)))); } });{/do}`,
      Start:
        '{print 1}<span title="{PRINT 2}">[[{print 3}->Hall]]</span>{panel853}{print Hello world}Branch{/panel853}{print 4}',
      Hall: 'Hall',
    }),
  });
  expect(Story.observe().errors).toEqual([]);
  const passage = document.querySelector('.passage')!;
  expect(passage.textContent).toBe('13Hello worldBranch4');
  expect(passage.querySelector('[title]')?.getAttribute('title')).toBe('2');
  expect(passage.querySelector('a')?.textContent).toBe('3');
});

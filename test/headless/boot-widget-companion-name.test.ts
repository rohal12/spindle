// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('renders companion-named widgets in passages, attributes and labels (#642 #796)', async () => {
  const names = ['option', 'next', 'case', 'else', 'elseif', 'default'];
  await bootStory({
    html: storyHtml({
      StoryVariables: '',
      StoryInit: names
        .map((name) => `{widget "${name}"}OPTION CONTENT{/widget}`)
        .join(''),
      Start: names
        .map(
          (name) =>
            `BEFORE {${name}} AFTER <span title="{${name}}">label</span> [[{${name}}->Hall]] <div>{${name}}</div>`,
        )
        .join('\n'),
      Hall: 'Hall',
    }),
  });
  const passage = document.querySelector('.passage')!;
  expect(
    passage.textContent?.match(/BEFORE OPTION CONTENT AFTER/g),
  ).toHaveLength(names.length);
  expect(passage.querySelector('span[title]')?.getAttribute('title')).toBe(
    'OPTION CONTENT',
  );
  expect(passage.querySelector('a')?.textContent).toBe('OPTION CONTENT');
  expect(document.querySelector('.error')).toBeNull();
});

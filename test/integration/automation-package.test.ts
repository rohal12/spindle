// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Headless from '../../types/headless';
import {
  parseAutomationYaml,
  runAutomation,
} from '@rohal12/spindle/automation';
import { storyHtml } from '../headless/story-html';

it('runs automation against the passed packaged runtime (#587)', async () => {
  const { bootStory } = (await import(
    pathToFileURL(resolve('dist/pkg/headless.js')).href
  )) as typeof Headless;
  const story = await bootStory({
    html: storyHtml({ StoryVariables: '', Start: 'Start', Other: 'Other' }),
  });
  const script = parseAutomationYaml(
    'name: Packaged runtime\nstart: Other\nsteps:\n  - assert: {passage: Other}',
  );
  const result = await runAutomation(story, script);
  expect(result).toEqual({ success: true, stepsRun: 1, errors: [] });
});

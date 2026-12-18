import type { StoryAction } from './action-registry';
import {
  checkFields,
  checkObject,
  isBoolean,
  isString,
  type Fail,
  type FieldCheck,
} from './utils/field-checks';

export interface ActionMatcher extends Partial<
  Pick<StoryAction, 'id' | 'target' | 'variable' | 'label'>
> {
  type?: string;
  /** `true` matches only disabled actions, `false` only enabled ones. */
  disabled?: boolean;
}

/** The matcher fields compared with the action field of the same name. */
const MATCHED_FIELDS = ['id', 'type', 'target', 'variable', 'label'] as const;

/**
 * Whether an action satisfies every field the matcher sets. Unset matcher
 * fields match anything.
 */
export function actionMatches(
  action: Omit<StoryAction, 'perform'>,
  matcher: ActionMatcher,
): boolean {
  return (
    MATCHED_FIELDS.every(
      (field) =>
        matcher[field] === undefined || action[field] === matcher[field],
    ) &&
    // An action that does not set `disabled` is enabled
    (matcher.disabled === undefined || !!action.disabled === matcher.disabled)
  );
}

const MATCHER_FIELDS: Record<string, [FieldCheck, string]> = {
  type: [isString, 'a string'],
  id: [isString, 'a string'],
  target: [isString, 'a string'],
  variable: [isString, 'a string'],
  label: [isString, 'a string'],
  disabled: [isBoolean, 'true or false'],
};

/**
 * A copy of `value` as an ActionMatcher, or `fail` naming `what` when it is not an
 * object of matcher fields with the right types. The automation YAML and
 * Story.setObservedActions() take matchers from authors.
 */
export function checkActionMatcher(
  value: unknown,
  what: string,
  fail: Fail,
): ActionMatcher {
  const matcher = checkObject(value, what, Object.keys(MATCHER_FIELDS), fail);
  checkFields(matcher, what, MATCHER_FIELDS, fail);
  // A copy: the author's object may change after it was checked
  return { ...matcher } as ActionMatcher;
}

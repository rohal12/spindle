import { actionAttributes } from '../../hooks/use-action';
import { defineMacro } from '../../define-macro';
import { ViewScopeContext } from '../../markup/render';
import {
  VARIABLE_PARAMETER,
  formControls,
  useVariableAction,
} from './input-macro';

defineMacro({
  name: 'radiobutton',
  interpolate: true,
  storeVar: true,
  parameters: [
    VARIABLE_PARAMETER,
    { name: 'value', type: 'text', holds: 'text', required: true },
    { name: 'label', type: 'text', holds: 'text' },
  ],
  render(_props, ctx) {
    const radioValue = ctx.args.value ?? '';
    const label = ctx.args.label ?? '';
    // One group per variable in each view (see ViewScopeContext)
    const view = ctx.hooks.useContext(ViewScopeContext);
    const initialValue = ctx.hooks.useRef(ctx.value);

    const action = useVariableAction(
      ctx,
      {
        type: 'radiobutton',
        key: `$${ctx.varName}:${radioValue}`,
        label: label || radioValue,
        perform: () => ctx.setValue!(radioValue),
      },
      (control) => {
        const radio = control as HTMLInputElement;
        const group = radio.form
          ? (formControls(radio.form).namedItem(radio.name) as
              RadioNodeList | HTMLInputElement | null)
          : null;
        const selected =
          group &&
          ('length' in group
            ? (Array.from(group).find(
                (node) => (node as HTMLInputElement).checked,
              ) as HTMLInputElement | undefined)
            : group.checked
              ? group
              : undefined);
        return selected ? selected.value : initialValue.current;
      },
    );

    return (
      <label
        id={ctx.id}
        class={ctx.cls}
      >
        <input
          type="radio"
          value={radioValue}
          {...actionAttributes(action, {})}
          name={view ? `radio-${view}-${ctx.varName}` : `radio-${ctx.varName}`}
          checked={ctx.value === radioValue}
          onChange={() => ctx.setValue!(radioValue)}
        />
        {label ? ` ${label}` : null}
      </label>
    );
  },
});

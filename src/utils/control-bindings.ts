import { mutateState } from '../execute-mutation';
import { runAsControlEdits } from './control-edits';
import { setByPath } from './object-path';
import { notifyVariableWrite } from './variable-writes';

interface ControlWrite {
  segments: readonly string[];
  value: unknown;
}

let pending: ControlWrite[] | undefined;

/** Commit related bindings together, preserving references and item edits. */
function commit(writes: readonly ControlWrite[]): void {
  if (!writes.length) return;
  runAsControlEdits(
    writes.map(({ segments }) => segments),
    () => {
      mutateState((work, adopt) => {
        for (const { segments, value } of writes) {
          setByPath(work.variables, segments, adopt(value), {
            createMissing: true,
          });
        }
      });
    },
  );
}

/** A control write, or one part of the form reset currently being collected. */
export function setControlValue(
  segments: readonly string[],
  value: unknown,
): void {
  const write = { segments, value };
  if (pending) pending.push(write);
  else {
    notifyVariableWrite(segments);
    commit([write]);
  }
}

/** Subscribers see the complete reset, never a partially reset form. */
export function batchControlValues(run: () => void): void {
  if (pending) return run();
  const writes: ControlWrite[] = [];
  pending = writes;
  try {
    run();
  } finally {
    pending = undefined;
  }
  commit(writes);
}

import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { PassageDialog } from './PassageDialog';
import {
  subscribeTriggerDialogs,
  shiftDialogQueue,
  dialogQueueLength,
  registerDialogHost,
} from '../triggers';
import type { QueuedDialog } from '../triggers';

interface DialogEntry extends QueuedDialog {
  id: number;
}

export function TriggerDialogHost() {
  const [stack, setStack] = useState<DialogEntry[]>([]);
  const nextId = useRef(0);
  const stackRef = useRef(stack);
  stackRef.current = stack;

  const push = useCallback((item: QueuedDialog) => {
    const entry = { ...item, id: nextId.current++ };
    setStack((prev) => [...prev, entry]);
  }, []);

  const closeEntry = useCallback((id: number) => {
    setStack((prev) => prev.filter((dialog) => dialog.id !== id));
  }, []);

  const handleClose = useCallback(() => {
    setStack((prev) => prev.slice(0, -1));
  }, []);

  const handleCloseAll = useCallback(() => {
    setStack([]);
  }, []);

  useEffect(() => {
    return registerDialogHost({
      close: handleClose,
      closeAll: handleCloseAll,
      push,
      isOpen: () => stackRef.current.length > 0,
    });
  }, [handleClose, handleCloseAll, push]);

  // Flush any dialogs that were queued before the host mounted
  useEffect(() => {
    return subscribeTriggerDialogs(() => {
      while (dialogQueueLength() > 0) {
        const next = shiftDialogQueue();
        if (next) push(next);
      }
    });
  }, [push]);

  if (stack.length === 0) return null;

  return (
    <>
      {stack.map((dialog) => (
        <PassageDialog
          key={dialog.id}
          passageName={dialog.passageName}
          panelClass={dialog.panelClass}
          onClose={() => closeEntry(dialog.id)}
          showCloseButton={dialog.showCloseButton}
          dismissible={dialog.dismissible}
        />
      ))}
    </>
  );
}

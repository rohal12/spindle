import { useSyncExternalStore } from 'preact/compat';
import { PassageDialog } from './PassageDialog';
import { getDialogRequests, subscribeTriggerDialogs } from '../triggers';

export function TriggerDialogHost() {
  const dialogs = useSyncExternalStore(
    subscribeTriggerDialogs,
    getDialogRequests,
  );

  return (
    <>
      {dialogs.map((request) => (
        <PassageDialog
          key={request.id}
          request={request}
          {...request.options}
        />
      ))}
    </>
  );
}

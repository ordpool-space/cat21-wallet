import { useMemo } from 'react';

import { Toast, ToastLayout } from '@leather.io/ui';

import type { HasChildren } from '@app/common/has-children';

// HACK -- Cat21: the messages that stay.
import { useKeptMessages } from './use-kept-messages';
import { ToastContext } from './use-toast';
import { useToastHandlers } from './use-toast-handlers';

function ToastsProvider(props: HasChildren) {
  const { children } = props;

  const {
    toasts,
    handleRemoveToast,
    handleDispatchError,
    handleDispatchInfo,
    handleDispatchSuccess,
    handleDispatchPromise,
  } = useToastHandlers();

  // HACK -- Cat21: shown by `KeptToast`.
  const { kept, keep, endKept, closeKept, closeOthers } = useKeptMessages();

  return (
    <ToastContext.Provider
      value={useMemo(
        () => ({
          error: handleDispatchError,
          info: handleDispatchInfo,
          success: handleDispatchSuccess,
          promise: handleDispatchPromise,
          kept,
          keep,
          endKept,
          closeKept,
          closeOthers,
        }),
        [
          handleDispatchError,
          handleDispatchInfo,
          handleDispatchSuccess,
          handleDispatchPromise,
          kept,
          keep,
          endKept,
          closeKept,
          closeOthers,
        ]
      )}
    >
      <Toast.Provider duration={2000}>
        {children}
        {Array.from(toasts).map(([key, toast]) => (
          <Toast.Root
            asChild
            forceMount
            key={key}
            onOpenChange={open => {
              if (!open) handleRemoveToast(key);
            }}
          >
            <Toast.Title>
              <ToastLayout message={toast.message} variant={toast.variant} />
            </Toast.Title>
          </Toast.Root>
        ))}
        <Toast.Viewport />
      </Toast.Provider>
    </ToastContext.Provider>
  );
}

export { ToastsProvider };

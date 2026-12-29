import { useDispatch } from 'react-redux';

import { settingsSlice } from './settings.slice';

// HACK -- Cat21: no page switches the network badge.
export const settingsActions = settingsSlice.actions;

export function useDismissMessage() {
  const dispatch = useDispatch();
  return (messageId: string) => dispatch(settingsActions.messageDismissed(messageId));
}

export function useTogglePrivateMode() {
  const dispatch = useDispatch();
  return () => dispatch(settingsActions.togglePrivateMode());
}

export function useToggleNotificationsEnabled() {
  const dispatch = useDispatch();
  return () => dispatch(settingsActions.toggleNotificationsEnabled());
}

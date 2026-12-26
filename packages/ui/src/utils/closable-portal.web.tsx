import { type ComponentType, type ReactNode, createContext, useContext } from 'react';

const AreOverlaysClosedContext = createContext(false);

interface ClosedOverlaysProps {
  areClosed: boolean;
  children: ReactNode;
}
/**
 * HACK -- Cat21: keeps every sheet, menu and hint below it closed while `areClosed`. They are
 * drawn outside the page they belong to, over everything, so hiding the page does not hide them.
 */
export function ClosedOverlays({ areClosed, children }: ClosedOverlaysProps) {
  return (
    <AreOverlaysClosedContext.Provider value={areClosed}>
      {children}
    </AreOverlaysClosedContext.Provider>
  );
}

export function useAreOverlaysClosed() {
  return useContext(AreOverlaysClosedContext);
}

/** HACK -- Cat21: `Portal`, which draws nothing while `ClosedOverlays` keeps it closed. */
export function closablePortal<Props extends object>(Portal: ComponentType<Props>) {
  return function ClosablePortal(props: Props) {
    return useAreOverlaysClosed() ? null : <Portal {...props} />;
  };
}

import { createContext, useContext } from 'react';

/**
 * Closes the phone drawer for a choice made inside it (hidden at once, the
 * page live again). Undefined outside the drawer.
 */
export const PhoneDrawerCloseContext = createContext<(() => void) | undefined>(undefined);

export function usePhoneDrawerClose(): (() => void) | undefined {
  return useContext(PhoneDrawerCloseContext);
}

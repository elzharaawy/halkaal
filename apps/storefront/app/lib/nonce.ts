import { createContext, useContext } from 'react';

/** The page's CSP nonce, set by the server entry (empty in the browser, where scripts already ran). */
export const NonceContext = createContext<string | undefined>(undefined);
export const useNonce = () => useContext(NonceContext);

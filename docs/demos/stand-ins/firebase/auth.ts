/** Firebase Auth with people who sign in at the press of a button. */
interface User {
  uid: string;
}
type Listener = (user: User | null) => void;
const auth = { currentUser: null as User | null, listeners: new Set<Listener>() };

export const getAuth = () => auth;
export function onAuthStateChanged(_auth: typeof auth, listener: Listener) {
  auth.listeners.add(listener);
  queueMicrotask(() => listener(auth.currentUser));
  return () => auth.listeners.delete(listener);
}
export function signInAs(uid: string | null) {
  auth.currentUser = uid === null ? null : { uid };
  for (const listener of auth.listeners) listener(auth.currentUser);
}

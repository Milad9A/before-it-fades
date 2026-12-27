// Which account this phone is used with. What waits on the phone belongs to the account it was recorded for.

const KNOWN = "has-logged-in";
/** Before there were accounts only one person could log in, and that is number 1 now. It is what KNOWN said then, too. */
const FIRST = 1;

export const currentAccount = (): number | undefined => Number(localStorage.getItem(KNOWN)) || undefined;
/** This phone has logged in before, so recording works without waiting for the server. */
export const isKnown = () => currentAccount() !== undefined;
export const setAccount = (account: number) => localStorage.setItem(KNOWN, `${account}`);
export const forgetAccount = () => localStorage.removeItem(KNOWN);

export interface Owned {
  /** Missing on what is from before there were accounts. */
  account?: number;
}
export const isOwn = ({ account = FIRST }: Owned) => account === currentAccount();

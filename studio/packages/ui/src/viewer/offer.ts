// What an AI opened in this window while the person had a comment under way (R4-20, 2026-12-08): the page stays as it
// is and says so (OfferBar); only the latest is kept.

export interface Offer {
  text: string;
  open(): void;
}

let current: Offer | null = null;
const listeners = new Set<() => void>();
const set = (o: Offer | null) => {
  current = o;
  listeners.forEach((l) => l());
};

export const offered = (): Offer | null => current;
export const offer = (o: Offer): void => set(o);
export const dropOffer = (): void => set(null);
export const watchOffer = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Whether an AI's open brought this address (the shell's `bg`), and the address without saying so. */
export function fromAi(hash: string): { ai: boolean; hash: string } {
  const plain = hash.replace(/&bg=1(?=&|$)/, "");
  return { ai: plain !== hash, hash: plain };
}

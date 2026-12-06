// A page without a clipboard, as one that is not a secure context is (plain http on a network
// address). user-event's setup() installs a clipboard of its own, so call this after it.

/** Runs `fn` with navigator.clipboard taken away, and puts it back afterwards. */
export async function withoutClipboard(fn: () => Promise<void>): Promise<void> {
  const had = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  try {
    await fn();
  } finally {
    if (had) Object.defineProperty(navigator, 'clipboard', had);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
}

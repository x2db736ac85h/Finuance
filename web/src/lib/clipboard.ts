// Copying text. A page that is not a secure context (plain http on a network address) has no
// navigator.clipboard at all, although the DOM's types say it always has one; there the copy fails
// like a refused one instead of throwing from the click (30.20).

/** Copies `text`; rejects when the browser has no clipboard or refuses. */
export function copyText(text: string): Promise<void> {
  const clip = (navigator as { clipboard?: Clipboard }).clipboard;
  return clip ? clip.writeText(text) : Promise.reject(new Error('no clipboard on this page'));
}

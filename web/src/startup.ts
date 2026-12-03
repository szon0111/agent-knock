/**
 * Waits for `work` for at most `ms`, and never throws. Start-up uses it so that a wallet extension
 * that is slow to answer `reconnect` cannot keep the page blank: the app renders, and the wallet
 * finishes reconnecting in the background.
 */
export async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
  ]);
  clearTimeout(timer);
}

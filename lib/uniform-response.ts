/**
 * Waits until at least `minMs` have passed since `started`, so answers that
 * must not differ (a real Member ID or a made-up one) also take about as long.
 */
export async function atLeast(started: number, minMs: number) {
  const left = minMs - (Date.now() - started)
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left))
}

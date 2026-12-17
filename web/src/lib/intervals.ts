export function mergeIntervals(spans: [number, number][]) {
  const out: [number, number][] = []
  for (const span of spans.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && last[1] >= span[0]) last[1] = Math.max(last[1], span[1])
    else out.push(span)
  }
  return out
}

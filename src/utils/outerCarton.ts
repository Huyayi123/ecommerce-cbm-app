export function readOuterCarton(notes: string) {
  const match = notes.match(/\[大箱尺寸cm:([0-9.]+),([0-9.]+),([0-9.]+)\]/);
  return { outerCartonLengthCm: Number(match?.[1] ?? 0), outerCartonWidthCm: Number(match?.[2] ?? 0), outerCartonHeightCm: Number(match?.[3] ?? 0) };
}
export function writeOuterCarton(item: { notes: string; outerCartonLengthCm?: number; outerCartonWidthCm?: number; outerCartonHeightCm?: number }): string {
  const clean = item.notes.replace(/\[大箱尺寸cm:[^\]]*\]/g, '').trim();
  const values = [item.outerCartonLengthCm ?? 0, item.outerCartonWidthCm ?? 0, item.outerCartonHeightCm ?? 0];
  return values.some(value => value > 0) ? [clean, '[大箱尺寸cm:' + values.join(',') + ']'].filter(Boolean).join('\n') : clean;
}

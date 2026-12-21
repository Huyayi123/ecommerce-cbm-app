export function reviewIssue(draft: { cartons: number; quantity: number; cbm: number }, pending: boolean) {
  const { cartons, quantity, cbm } = draft;
  if (pending) return '';
  if (!cartons && (quantity !== 0 || cbm !== 0)) return '装柜 0 件时，数量和 CBM 均须为 0';
  if (cartons > 0 && quantity <= 0) return '装柜 ' + cartons + ' 件，产品数量须大于 0';
  if (cbm < 0) return 'CBM 不能为负数';
  return '';
}

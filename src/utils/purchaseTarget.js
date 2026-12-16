export function stockMonthsForMonthlySales(basis) {
  return basis > 50 ? 5 : basis >= 20 ? 4 : 3;
}

export function purchaseTarget(monthlySales) {
  const basis = monthlySales * 0.5;
  const stockMonths = stockMonthsForMonthlySales(basis);
  return { stockMonths, targetQuantity: Math.round(basis * stockMonths * 100) / 100 };
}

// Older snapshots identify Aicom fixed targets only in the product message.
export function savedPurchaseTarget(row) {
  const result = purchaseTarget(row.monthlySales);
  if (row.shopName === 'Aicom' && row.messages.some(message =>
    message.includes('新品预测') && (message.includes('目标补货') || message.includes('暂不补订'))
  )) result.targetQuantity = row.targetQuantity;
  return result;
}

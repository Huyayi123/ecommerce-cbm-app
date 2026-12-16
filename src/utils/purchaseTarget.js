export const coverage = Object.freeze({
  factor: 0.5, low: 20, high: 50, lowMonths: 3, middleMonths: 4, highMonths: 5,
});

export function stockMonthsForMonthlySales(basis) {
  if (basis > coverage.high) return coverage.highMonths;
  return basis >= coverage.low ? coverage.middleMonths : coverage.lowMonths;
}

export function purchaseTarget(monthlySales) {
  const basis = monthlySales * coverage.factor;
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

const NEW_PRODUCT_RULES = {
  Bestby: [
    { limit: 60, multiplier: 3 },
    { limit: 100, multiplier: 2 },
    { limit: 200, multiplier: 1.5 },
  ],
  Arfast: [
    { limit: 15, multiplier: 3 },
    { limit: 40, multiplier: 1.5 },
  ],
  Aicom: [
    { limit: 25, multiplier: 2 },
  ],
};

function newProductRulesForStore(storeName) {
  return NEW_PRODUCT_RULES[storeName] || [];
}

function newProductMultiplierForRank(storeName, rank) {
  const rule = newProductRulesForStore(storeName).find((item) => rank > 0 && rank <= item.limit);
  return rule?.multiplier ?? 1;
}

function applySuggestedQuantityMinimum(monthlySales, quantity) {
  if (monthlySales >= 10 && quantity > 0 && quantity < 50) return 50;
  if (monthlySales >= 5 && monthlySales < 10 && quantity > 0 && quantity < 30) return 30;
  return quantity;
}

function aicomDirectTargetQuantity(rank, rawMonthlySales) {
  if (rank <= 0 || rank > 15) return null;
  if (rawMonthlySales <= 3) {
    return {
      targetQuantity: 0,
      message: `新品预测：第 ${rank} 新，原始销量 ${rawMonthlySales}，未超过 3，暂不补订`,
    };
  }
  if (rawMonthlySales <= 5) {
    return {
      targetQuantity: 40,
      message: `新品预测：第 ${rank} 新，原始销量 ${rawMonthlySales}，目标补货 40 个`,
    };
  }
  if (rawMonthlySales <= 8) {
    return {
      targetQuantity: 50,
      message: `新品预测：第 ${rank} 新，原始销量 ${rawMonthlySales}，目标补货 50 个`,
    };
  }
  return {
    targetQuantity: 60,
    message: `新品预测：第 ${rank} 新，原始销量 ${rawMonthlySales}，目标补货 60 个`,
  };
}

function forecastMonthlySales(storeName, rank, rawMonthlySales) {
  if (storeName === 'Aicom' && rank > 0 && rank <= 15) {
    return { monthlySales: rawMonthlySales, message: '' };
  }

  const multiplier = newProductMultiplierForRank(storeName, rank);
  if (multiplier > 1 && rawMonthlySales > 0) {
    return {
      monthlySales: rawMonthlySales * multiplier,
      message: `新品预测：第 ${rank} 新，原始销量 ${rawMonthlySales}，按 ${multiplier} 倍预测`,
    };
  }
  return { monthlySales: rawMonthlySales, message: '' };
}

export { newProductRulesForStore, applySuggestedQuantityMinimum, aicomDirectTargetQuantity, forecastMonthlySales };

export function suggestedPurchase(monthlySales, targetQuantity, stock) {
  const remaining = targetQuantity - stock.localStockQuantity - stock.takealotStockQuantity
    - stock.stockOnWayQuantity - stock.inTransitQuantity - stock.pendingPoolQuantity - stock.haichuanStockQuantity;
  return applySuggestedQuantityMinimum(monthlySales, Math.max(0, Math.round(remaining * 100) / 100));
}

import assert from 'node:assert/strict';
import { purchaseTarget, savedPurchaseTarget } from '../src/utils/purchaseTarget.js';
import { applySuggestedQuantityMinimum, stockMonthsForMonthlySales } from '../api/cron/takealot-weekly-sync.js';

for (const [sales, months, target] of [
  [0, 3, 0], [39, 3, 58.5], [40, 4, 80], [89, 4, 178], [100, 4, 200], [101, 5, 252.5],
]) {
  assert.equal(stockMonthsForMonthlySales(sales / 2), months);
  assert.deepEqual(purchaseTarget(sales), { stockMonths: months, targetQuantity: target });
}

const saved = { sku: '9902710766546', shopName: 'Bestby', monthlySales: 89, targetQuantity: 356, messages: ['Not Buyable'] };
const result = savedPurchaseTarget(saved);
assert.deepEqual(result, purchaseTarget(89));
assert.equal(applySuggestedQuantityMinimum(89, result.targetQuantity - 4 - 1), 173);
assert.equal(applySuggestedQuantityMinimum(89, result.targetQuantity - 4), 174);
assert.equal(savedPurchaseTarget({ ...saved, shopName: 'Aicom', targetQuantity: 40,
  messages: ['新品预测：第 1 新，原始销量 5，目标补货 40 个'] }).targetQuantity, 40);
console.log('Stock target regression tests passed');

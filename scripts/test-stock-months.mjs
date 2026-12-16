import assert from 'node:assert/strict';
import { suggestedPurchase, purchaseTarget, savedPurchaseTarget } from '../src/utils/purchaseTarget.js';
import { calculateStoreSuggestions, applySuggestedQuantityMinimum, stockMonthsForMonthlySales } from '../api/cron/takealot-weekly-sync.js';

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

const stock = { localStockQuantity: 4, takealotStockQuantity: 0, stockOnWayQuantity: 1,
  inTransitQuantity: 0, pendingPoolQuantity: 0, haichuanStockQuantity: 0 };
assert.equal(suggestedPurchase(89, result.targetQuantity, stock), 173);
assert.equal(suggestedPurchase(89, 178, { ...stock, takealotStockQuantity: 3,
  pendingPoolQuantity: 10, inTransitQuantity: 20, haichuanStockQuantity: 30 }), 110);
assert.equal(suggestedPurchase(89, 178, { ...stock, inTransitQuantity: 173 }), 0);
assert.equal(suggestedPurchase(10, 15, stock), 50);
assert.equal(suggestedPurchase(9, 13.5, stock), 30);

const inventory = { rows: [{ sku: saved.sku, __availabilityStatus: 'not_buyable',
  __historicalMonthlySales: 89, total_stock_on_way: 1 }] };
const weekly = (notes = '') => calculateStoreSuggestions('Bestby', inventory,
  [{ sku: saved.sku, shop_name: 'Bestby', notes }], [], []).suggestions[0];
assert.equal(weekly().target_quantity, 178);
assert.equal(weekly().suggested_quantity, 173);
assert.equal(weekly('[清仓不补货]').suggested_quantity, 0);
console.log('Stock target regression tests passed');

import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, length: 0 }, configurable: true });
const server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true }, appType: 'custom' });
try {
  const { SalesSuggestionPage } = await server.ssrLoadModule('/src/pages/SalesSuggestionPage.tsx');
  for (const [onWay, expected] of [[1, 173], [0, 174]]) {
    const html = renderToStaticMarkup(createElement(SalesSuggestionPage, {
      skuItems: [], purchaseRecords: [], haichuanWarehouseLots: [],
      savedSuggestions: [{ ...saved, ...stock, stockOnWayQuantity: onWay, rowId: 'old', suggestedQuantity: 351 }],
    }));
    assert.ok(html.includes(saved.sku));
    assert.ok(html.includes('value="' + expected + '"'), 'Incorrect saved purchase suggestion');
    assert.ok(!html.includes('value="351"'));
  }
  console.log('Saved suggestion page regression tests passed');
} finally {
  await server.close();
}

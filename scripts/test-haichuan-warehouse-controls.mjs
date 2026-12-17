import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';

const tempDir = await mkdtemp(join(tmpdir(), 'haichuan-warehouse-controls-'));

async function compile(sourceName, outputName, transform = (source) => source) {
  const sourcePath = new URL(`../src/utils/${sourceName}`, import.meta.url);
  const source = transform(await readFile(sourcePath, 'utf8'));
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  await writeFile(join(tempDir, outputName), compiled, 'utf8');
}

try {
  await compile('number.ts', 'number.mjs');
  await compile('purchaseRecords.ts', 'purchaseRecords.mjs', (source) => source.replace("'./number'", "'./number.mjs'"));
  await compile('haichuan.ts', 'haichuan.mjs', (source) => source
    .replace("'./number'", "'./number.mjs'")
    .replace("'./purchaseRecords'", "'./purchaseRecords.mjs'"));
  const controls = await import(`file:///${join(tempDir, 'haichuan.mjs').replaceAll('\\', '/')}`);

  const lots = [
    { id: 'available', remainingCartonCount: 4, reservedCartonCount: 0 },
    { id: 'frozen', remainingCartonCount: 3, reservedCartonCount: 1 },
    { id: 'empty', remainingCartonCount: 0, reservedCartonCount: 0 },
  ];
  assert.deepEqual(controls.selectableHaichuanWarehouseLots(lots).map((lot) => lot.id), ['available']);
  assert.deepEqual(controls.toggleAllHaichuanWarehouseLots({ hidden: 2 }, lots), { hidden: 2, available: 4 });
  assert.deepEqual(controls.toggleAllHaichuanWarehouseLots({ hidden: 2, available: 4 }, lots), { hidden: 2 });

  const stock = [100, 80, 50].map((n, index) => ({
    id: String(index), remainingCartonCount: n, reservedCartonCount: 0, productDetails: [],
    remainingProductQuantity: n * 10, remainingCbm: n / 10, hasPackingVariance: true,
  }));
  const plan = left => controls.planHaichuanLoading([...stock, lots[1]], left);
  assert.deepEqual(plan({0: 5, 2: 50}).items, [
    {warehouseLotId: '0', requestedCartonCount: 95}, {warehouseLotId: '1', requestedCartonCount: 80},
  ]);
  assert.equal(plan({0: 5, 2: 50}).quantity, 1750);
  assert.equal(plan({0: 5, 2: 50}).cbm, 17.5);
  assert.equal(plan({}).total, 230);
  assert.equal(plan({}).items.length, 3);
  assert.deepEqual(plan({0: 100, 1: 80, 2: 50}).items, []);
  for (const left of [{0: 101}, {1: 0}, {0: 1.2}, {missing: 1}, {frozen: 1}]) {
    assert.ok(plan(left).error);
    assert.deepEqual(plan(left).items, []);
  }
  stock[0].productDetails = [{}, {}];
  assert.ok(plan({0: 5}).error);
  assert.equal(plan({0: 100}).items.length, 2);

  const lot = { initialProductQuantity: 100, remainingProductQuantity: 70, initialCbm: 2, unitCbm: 0.02 };
  assert.deepEqual(controls.previewHaichuanWarehouseQuantity(lot, 80), {
    consumed: 30,
    remaining: 50,
    remainingCbm: 1,
    valid: true,
  });
  assert.equal(controls.previewHaichuanWarehouseQuantity(lot, 29).valid, false);

  const record = {
    purchaseQuantity: 80,
    confirmedPurchaseQuantity: 90,
    cartonCount: 4,
    unitsPerCarton: 20,
    tailQuantity: 5,
    manualTotalCartonCount: 7,
    manualPurchaseTotalQuantity: 105,
    manualTotalAmount: null,
    manualTotalCbm: null,
    manualIsMixed: null,
    mixedGroups: [],
    isMixed: false,
    purchasePrice: 0,
    freightCost: 0,
    totalAmount: 0,
    totalCbm: 0,
    unitCbm: 0,
  };
  assert.deepEqual(controls.haichuanPendingInboundSyncValues(record), {
    purchaseTotalQuantity: 105,
    declaredTotalCartonCount: 7,
    declaredUnitsPerCarton: 20,
    declaredTailQuantity: 5,
  });
  assert.deepEqual(controls.haichuanApprovedLoadingSyncValues(record), {
    approvedCartonCount: 7,
    approvedProductQuantity: 105,
  });

  console.log('Haichuan warehouse controls tests passed');
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

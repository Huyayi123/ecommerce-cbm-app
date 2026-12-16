export const coverage: Readonly<{ factor: number; low: number; high: number; lowMonths: number; middleMonths: number; highMonths: number }>;
export function stockMonthsForMonthlySales(basis: number): number;
export function purchaseTarget(monthlySales: number): { stockMonths: number; targetQuantity: number };
export function savedPurchaseTarget(row: {
  monthlySales: number; shopName?: string; messages: string[]; targetQuantity: number;
}): ReturnType<typeof purchaseTarget>;
export function newProductRulesForStore(store: string): {limit: number; multiplier: number}[];
export function aicomDirectTargetQuantity(rank: number, sales: number): {targetQuantity: number; message: string} | null;
export function forecastMonthlySales(store: string, rank: number, sales: number): {monthlySales: number; message: string};
export function applySuggestedQuantityMinimum(sales: number, quantity: number): number;
export function suggestedPurchase(sales: number, target: number, stock: {
  localStockQuantity: number; takealotStockQuantity: number; stockOnWayQuantity: number;
  inTransitQuantity: number; pendingPoolQuantity: number; haichuanStockQuantity: number;
}): number;

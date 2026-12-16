export function stockMonthsForMonthlySales(basis: number): number;
export function purchaseTarget(monthlySales: number): { stockMonths: number; targetQuantity: number };
export function savedPurchaseTarget(row: {
  monthlySales: number; shopName?: string; messages: string[]; targetQuantity: number;
}): ReturnType<typeof purchaseTarget>;

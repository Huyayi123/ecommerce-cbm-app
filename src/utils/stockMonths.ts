export function stockMonthsForMonthlySales(monthlySales: number): number {
  if (monthlySales > 50) return 5;
  if (monthlySales >= 20) return 4;
  return 3;
}

export function stockMonthsRuleDescription(): string {
  return '订货规则：销量基准＝最新月度销量 × 0.5；基准 > 50 用5个月，20-50 用4个月，20以下用3个月';
}

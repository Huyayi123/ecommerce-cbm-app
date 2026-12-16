import { coverage } from './purchaseTarget.js';

export function stockMonthsRuleDescription(): string {
  const { factor, low, high, lowMonths, middleMonths, highMonths } = coverage;
  return `订货规则：销量基准＝最新月度销量 × ${factor}；基准 > ${high} 用${highMonths}个月，${low}～${high} 用${middleMonths}个月，低于${low}用${lowMonths}个月`;
}

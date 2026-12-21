// The overview's cards in the legacy OV_DEFS order, with Goals (Phase 20) after the budgets row and
// the income cards of 0.10.2 beside their spending counterparts (the grid places them by their
// class, see app.css "overview").

import type { ChartDef } from '../charts/types';
import { balanceChart } from './Balance';
import { budgetsChart } from './Budgets';
import { cashFlowChart } from './CashFlow';
import { highlightsChart } from './Highlights';
import { incomeWeeksChart } from './IncomeWeeks';
import { goalsChart } from './Goals';
import { sankeyChart } from './Sankey';
import { savingsChart } from './Savings';
import { largestChart, largestIncomeChart, recurringChart } from './Tables';
import { weekdayChart } from './Weekday';

export const OV_CHARTS: readonly ChartDef[] = [
  highlightsChart,
  cashFlowChart,
  budgetsChart,
  recurringChart,
  goalsChart,
  sankeyChart,
  largestChart,
  largestIncomeChart,
  savingsChart,
  weekdayChart,
  incomeWeeksChart,
  balanceChart,
];

export const ovChartOf = (k: string): ChartDef | undefined => OV_CHARTS.find((c) => c.key === k);

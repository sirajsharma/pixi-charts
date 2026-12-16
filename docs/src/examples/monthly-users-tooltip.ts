import type { TooltipRenderer } from 'pixi-charts';

export const monthlyUsersTooltip: TooltipRenderer = (row) => {
  const card = document.createElement('div');
  card.className = 'monthly-users-tooltip';
  const month = document.createElement('strong');
  month.textContent = String(row.month);
  card.append(month, `${Number(row.monthly_active_users).toLocaleString()} active users`);
  return card;
};

import { barVerticalSpec } from '../examples/bar-vertical';
import { monthlyUsersTooltip } from '../examples/monthly-users-tooltip';
import '../styles/monthly-users-tooltip.css';
import { LiveChart } from './LiveChart';

export function TooltipDemo() {
  return (
    <LiveChart
      spec={barVerticalSpec}
      renderTooltip={monthlyUsersTooltip}
      height={360}
      ariaLabel="Monthly active users by month"
    />
  );
}

import { PERIODS, type Period } from './periods';

/** Quick look-back periods. `value` is null when a custom date range is shown instead. */
export function PeriodPicker({
  value,
  onChange,
}: {
  value: Period | null;
  onChange: (period: Period) => void;
}) {
  return (
    <div className="view-switch" role="group" aria-label="Period">
      {PERIODS.map((period) => (
        <button
          key={period}
          type="button"
          className="view-switch__option"
          aria-pressed={value === period}
          onClick={() => onChange(period)}
        >
          {period} days
        </button>
      ))}
    </div>
  );
}

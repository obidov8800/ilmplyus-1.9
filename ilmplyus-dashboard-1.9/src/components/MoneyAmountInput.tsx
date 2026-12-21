import type { InputHTMLAttributes } from 'react';
import { formatMoneyInput, sanitizeMoneyInput } from '@/utils/moneyAmount';

/* ------------------------------------------------------------------ *
 * Pul summasi maydoni — moliya va qarz formalarida umumiy (1.9, audit 3.17).
 * Minus va harflar kiritilmaydi; maydondan chiqilganda «500.000» → «500 000»
 * ko'rinishiga keltiriladi. Qiymatni o'qish: `parseMoneyAmount` (`@/utils/moneyAmount`).
 * ------------------------------------------------------------------ */

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: string;
  onChange: (value: string) => void;
};

const MoneyAmountInput = ({ value, onChange, onBlur, ...rest }: Props) => (
  <input
    {...rest}
    type="text"
    inputMode="decimal"
    autoComplete="off"
    value={value}
    onChange={(e) => onChange(sanitizeMoneyInput(e.target.value))}
    onBlur={(e) => {
      const formatted = formatMoneyInput(value);
      if (formatted !== value) onChange(formatted);
      onBlur?.(e);
    }}
  />
);

export default MoneyAmountInput;

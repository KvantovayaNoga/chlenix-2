// ============================================================
// Поле объёма хранения — всегда в ГБ.
// Конвертация единиц (КБ/МБ/ТБ/ПБ) убрана: значение и ввод — только в Гб,
// допускается дробный ввод ТОЛЬКО через запятую (например, 12,5);
// точка и прочие символы отбрасываются с понятной подсказкой.
// ============================================================
import { useEffect, useState } from 'react';
import { formatDecimal, parseDecimalInput, sanitizeDecimalText } from '../utils/virtualization';

interface Props {
  label: string;
  /** Значение в ГБ (или null) */
  valueGB: number | null | undefined;
  onChange: (gb: number | null) => void;
  placeholder?: string;
  hint?: string;
}

export function StorageField({ label, valueGB, onChange, placeholder, hint }: Props) {
  const [text, setText] = useState<string>(() => (valueGB != null ? formatDecimal(valueGB) : ''));
  const [warn, setWarn] = useState<string>('');

  // Внешнее изменение значения -> обновить отображение (в ГБ)
  useEffect(() => {
    if (valueGB == null) {
      setText('');
      return;
    }
    setText(formatDecimal(valueGB));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueGB]);

  const handleTextChange = (raw: string) => {
    // Допускается ввод только цифр и запятой; точка запрещена
    const [cleaned, dropped] = sanitizeDecimalText(raw);
    if (dropped) {
      setWarn('Допускается ввод только цифр и запятой (например, 12,5). Точка как разделитель не используется.');
    } else {
      setWarn('');
    }
    setText(cleaned);
    const num = parseDecimalInput(cleaned);
    if (num == null) onChange(null);
    else onChange(num);
  };

  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{label}, Гб</label>
      <div className="relative">
        <input
          type="text"
          inputMode="decimal"
          value={text}
          onChange={(e) => handleTextChange(e.target.value)}
          className="w-full px-3 py-2 pr-10 border border-gray-200 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-mono"
          placeholder={placeholder || 'Например: 480 или 12,5'}
          title="Значение в Гб. Дробные значения — только через запятую"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400 pointer-events-none">Гб</span>
      </div>
      {warn ? (
        <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">{warn}</p>
      ) : hint ? (
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">{hint}</p>
      ) : (
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">Объём указывается в Гб. Дробные значения — только через запятую.</p>
      )}
    </div>
  );
}

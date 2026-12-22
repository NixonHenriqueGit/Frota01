import { formatPlateDisplay, isMercosulPlate } from '../../shared/plates.ts';

interface PlateBadgeProps {
  plate: string;
  size?: 'sm' | 'md' | 'lg';
}

export function PlateBadge({ plate, size = 'md' }: PlateBadgeProps) {
  const mercosul = isMercosulPlate(plate);
  const display = formatPlateDisplay(plate);

  const dims =
    size === 'sm'
      ? 'w-[96px] rounded-[5px] border'
      : size === 'lg'
        ? 'w-[180px] rounded-lg border-2'
        : 'w-[128px] rounded-md border-[1.5px]';

  const barClass =
    size === 'sm'
      ? 'h-[11px] text-[6.5px] tracking-[0.14em]'
      : size === 'lg'
        ? 'h-[20px] text-[10px] tracking-[0.18em]'
        : 'h-[15px] text-[8px] tracking-[0.16em]';

  const textClass =
    size === 'sm'
      ? 'py-0.5 text-[12px]'
      : size === 'lg'
        ? 'py-1.5 text-[24px]'
        : 'py-1 text-[16px]';

  return (
    <div
      className={`inline-flex flex-col overflow-hidden border-slate-800 select-none shrink-0 ${dims} ${
        mercosul ? 'bg-white' : 'bg-slate-200'
      }`}
    >
      <div
        className={`flex items-center justify-center font-bold text-white leading-none ${barClass} ${
          mercosul ? 'bg-blue-700' : 'bg-slate-700'
        }`}
      >
        {mercosul ? 'BRASIL' : 'FROTA'}
      </div>
      <div
        className={`text-center font-mono font-bold tracking-wider text-slate-900 leading-none tabular-nums ${textClass}`}
      >
        {display}
      </div>
    </div>
  );
}

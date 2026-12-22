import { useRef } from 'react';
import type { ChangeEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { formatKm, formatLiters } from '../../shared/comparison.ts';
import type { OcrReading } from '../types.ts';

interface PhotoCaptureCardProps {
  kind: 'odometer' | 'liters' | 'plate';
  title: string;
  hint: string;
  photoDataUrl: string | null;
  analyzing?: boolean;
  reading?: OcrReading | null;
  ocrError?: string;
  onSelectFile: (file: File) => void;
  onRetryOcr?: () => void;
}

export function PhotoCaptureCard({
  kind,
  title,
  hint,
  photoDataUrl,
  analyzing = false,
  reading = null,
  ocrError = '',
  onSelectFile,
  onRetryOcr,
}: PhotoCaptureCardProps) {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const isPlate = kind === 'plate';

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      onSelectFile(file);
    }
    e.target.value = '';
  }

  const formattedDetected =
    !isPlate && reading?.detectedValue !== null && reading?.detectedValue !== undefined
      ? kind === 'odometer'
        ? formatKm(reading.detectedValue)
        : formatLiters(reading.detectedValue)
      : null;

  const confidenceLabel =
    reading?.confidence === 'high'
      ? 'Alta confiança'
      : reading?.confidence === 'medium'
        ? 'Confiança média'
        : 'Baixa confiança';

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <p className="text-xs text-slate-500 mt-0.5">{hint}</p>
        </div>
        {isPlate ? (
          photoDataUrl && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Anexada
            </span>
          )
        ) : (
          reading && !analyzing && formattedDetected && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Lido
            </span>
          )
        )}
      </div>

      {/* Hidden inputs: one forces rear camera on mobile, one allows gallery/desktop file */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleChange}
        className="sr-only"
        aria-label={`Tirar foto: ${title}`}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handleChange}
        className="sr-only"
        aria-label={`Enviar imagem da galeria: ${title}`}
      />

      {photoDataUrl ? (
        <div className="relative overflow-hidden rounded-lg border border-slate-200 bg-slate-100 aspect-[16/10]">
          <img
            src={photoDataUrl}
            alt={title}
            className="w-full h-full object-cover"
            referrerPolicy="no-referrer"
          />
          {!isPlate && analyzing && (
            <div className="absolute inset-0 bg-slate-900/65 flex flex-col items-center justify-center gap-2 text-white px-4 text-center">
              <Loader2 className="h-6 w-6 animate-spin" />
              <span className="text-sm font-medium">
                {kind === 'odometer'
                  ? 'Lendo quilometragem da foto...'
                  : 'Lendo litragem da bomba...'}
              </span>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => cameraInputRef.current?.click()}
          className="w-full aspect-[16/10] rounded-lg border border-dashed border-slate-300 bg-slate-50 hover:bg-slate-100 transition-colors flex flex-col items-center justify-center gap-2 px-4 text-center cursor-pointer"
        >
          <div className="h-11 w-11 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-700">
            <Camera className="h-5 w-5" />
          </div>
          <span className="text-sm font-medium text-slate-800">
            Toque para fotografar
          </span>
          <span className="text-xs text-slate-500">
            {isPlate
              ? 'Enquadre a placa dianteira ou traseira'
              : kind === 'odometer'
                ? 'Enquadre o hodômetro total (ODO)'
                : 'Enquadre o campo LITROS da bomba'}
          </span>
        </button>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => cameraInputRef.current?.click()}
          className="flex-1 min-h-[44px] px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <Camera className="h-4 w-4" />
          {photoDataUrl ? 'Tirar nova foto' : 'Abrir câmera'}
        </button>
        <button
          type="button"
          onClick={() => galleryInputRef.current?.click()}
          className="min-h-[44px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Upload className="h-4 w-4" />
          Galeria
        </button>
        {!isPlate && photoDataUrl && !analyzing && onRetryOcr && (
          <button
            type="button"
            onClick={onRetryOcr}
            className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            title="Ler novamente esta foto"
          >
            <RefreshCw className="h-4 w-4" />
            Reler
          </button>
        )}
      </div>

      {/* Feedback */}
      {ocrError && !analyzing && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{ocrError}</span>
        </div>
      )}

      {isPlate && photoDataUrl && !ocrError && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-900">
          Foto da placa pronta para aparecer no comprovante.
        </div>
      )}

      {!isPlate && reading && !analyzing && (
        <div
          className={`rounded-lg border px-3 py-2.5 text-xs ${
            formattedDetected
              ? reading.confidence === 'low'
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-slate-200 bg-slate-50 text-slate-700'
          }`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium">
              {formattedDetected ? 'Identificado na foto' : 'Conferência visual'}
            </span>
            {formattedDetected ? (
              <span className="opacity-80">{confidenceLabel}</span>
            ) : null}
          </div>
          {formattedDetected ? (
            <div className="mt-1 font-mono text-base font-bold tabular-nums">
              {formattedDetected}
              {reading.rawText ? (
                <span className="ml-2 text-xs font-normal opacity-75">
                  (visor: {reading.rawText})
                </span>
              ) : null}
            </div>
          ) : null}
          {reading.notes ? <p className="mt-1 opacity-90">{reading.notes}</p> : null}
        </div>
      )}
    </div>
  );
}

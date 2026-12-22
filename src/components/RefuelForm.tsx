import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  HelpCircle,
  Loader2,
  Play,
  Search,
} from 'lucide-react';
import {
  compareKm,
  compareLiters,
  computeOverallStatus,
  currentTimeHHMM,
  formatKm,
  formatLiters,
  parseIntegerKm,
  parseLocaleNumber,
} from '../../shared/comparison.ts';
import { formatPlateDisplay } from '../../shared/plates.ts';
import { analyzePhoto, createRecord } from '../lib/api.ts';
import { compressImageFile } from '../lib/image.ts';
import type {
  FieldMatchStatus,
  FuelRecord,
  OcrReading,
  RecordsSummary,
} from '../types.ts';
import { PhotoCaptureCard } from './PhotoCaptureCard.tsx';
import { PlateBadge } from './PlateBadge.tsx';

interface RefuelFormProps {
  plates: string[];
  lastKmByPlate: Record<string, number>;
  onRecordSaved: (
    record: FuelRecord,
    summary: RecordsSummary,
    kmPhotoDataUrl: string,
    litersPhotoDataUrl: string,
    platePhotoDataUrl: string
  ) => void;
}

type FlowStep = 0 | 1 | 2 | 3 | 4;

const STEP_LABELS: Array<{ num: 1 | 2 | 3 | 4; label: string }> = [
  { num: 1, label: 'Placa' },
  { num: 2, label: 'Dados' },
  { num: 3, label: 'Fotos' },
  { num: 4, label: 'Registrar' },
];

function StatusCell({ status, diffText }: { status: FieldMatchStatus; diffText: string }) {
  if (status === 'match') {
    return (
      <div className="flex items-center justify-end gap-1.5 text-emerald-700 font-semibold text-xs whitespace-nowrap">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span>Conferido</span>
      </div>
    );
  }
  if (status === 'mismatch') {
    return (
      <div className="flex flex-col items-end text-amber-800">
        <span className="inline-flex items-center gap-1 font-semibold text-xs whitespace-nowrap">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Divergente
        </span>
        <span className="font-mono text-[11px] tabular-nums">{diffText}</span>
      </div>
    );
  }
  if (status === 'unreadable') {
    return (
      <div className="flex items-center justify-end gap-1 text-amber-700 font-medium text-xs whitespace-nowrap">
        <HelpCircle className="h-4 w-4 shrink-0" />
        <span>Revisão</span>
      </div>
    );
  }
  return <span className="text-xs text-slate-400 whitespace-nowrap">Aguardando</span>;
}

export function RefuelForm({ plates, lastKmByPlate, onRecordSaved }: RefuelFormProps) {
  const [step, setStep] = useState<FlowStep>(0);
  const [startTime, setStartTime] = useState<string | null>(null);

  const [plateSearch, setPlateSearch] = useState('');
  const [plate, setPlate] = useState('');
  const [driverName, setDriverName] = useState('');
  const [kmInput, setKmInput] = useState('');
  const [litersInput, setLitersInput] = useState('');
  const [observation, setObservation] = useState('');

  const [platePhoto, setPlatePhoto] = useState<string | null>(null);
  const [platePhotoError, setPlatePhotoError] = useState('');

  const [kmPhoto, setKmPhoto] = useState<string | null>(null);
  const [kmReading, setKmReading] = useState<OcrReading | null>(null);
  const [kmAnalyzing, setKmAnalyzing] = useState(false);
  const [kmOcrError, setKmOcrError] = useState('');

  const [litersPhoto, setLitersPhoto] = useState<string | null>(null);
  const [litersReading, setLitersReading] = useState<OcrReading | null>(null);
  const [litersAnalyzing, setLitersAnalyzing] = useState(false);
  const [litersOcrError, setLitersOcrError] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [stepError, setStepError] = useState('');

  const filteredPlates = useMemo(() => {
    const q = plateSearch.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!q) return plates;
    return plates.filter((p) => p.includes(q));
  }, [plates, plateSearch]);

  const kmTyped = useMemo(() => parseIntegerKm(kmInput), [kmInput]);
  const litersTyped = useMemo(() => parseLocaleNumber(litersInput), [litersInput]);
  const previousKm = plate ? (lastKmByPlate[plate] ?? null) : null;
  const kmBelowPrevious =
    previousKm !== null && kmTyped !== null && kmTyped < previousKm;

  const kmComp = useMemo(
    () => compareKm(kmTyped, kmReading?.detectedValue ?? null, Boolean(kmPhoto)),
    [kmTyped, kmReading, kmPhoto]
  );
  const litersComp = useMemo(
    () => compareLiters(litersTyped, litersReading?.detectedValue ?? null, Boolean(litersPhoto)),
    [litersTyped, litersReading, litersPhoto]
  );
  const overallStatus = useMemo(
    () => computeOverallStatus(kmComp.status, litersComp.status, kmBelowPrevious),
    [kmComp.status, litersComp.status, kmBelowPrevious]
  );

  function resetAll() {
    setStep(0);
    setStartTime(null);
    setPlateSearch('');
    setPlate('');
    setDriverName('');
    setKmInput('');
    setLitersInput('');
    setObservation('');
    setPlatePhoto(null);
    setPlatePhotoError('');
    setKmPhoto(null);
    setKmReading(null);
    setKmOcrError('');
    setLitersPhoto(null);
    setLitersReading(null);
    setLitersOcrError('');
    setStepError('');
  }

  function handleStart() {
    const now = currentTimeHHMM();
    setStartTime(now);
    setStepError('');
    setStep(1);
  }

  function goToStep2() {
    setStepError('');
    if (!plate) {
      setStepError('Selecione a placa do veículo para continuar.');
      return;
    }
    setStep(2);
  }

  function goToStep3() {
    setStepError('');
    if (driverName.trim().length < 2) {
      setStepError('Informe o nome do motorista.');
      return;
    }
    if (kmTyped === null) {
      setStepError('Digite a quilometragem (KM) atual do veículo.');
      return;
    }
    if (litersTyped === null || litersTyped <= 0) {
      setStepError('Digite a quantidade de litros abastecida.');
      return;
    }
    setStep(3);
  }

  function goToStep4() {
    setStepError('');
    if (!platePhoto) {
      setStepError('Tire ou anexe a foto da placa do veículo antes de avançar.');
      return;
    }
    if (!kmPhoto) {
      setStepError('Tire ou anexe a foto do KM (hodômetro) antes de avançar.');
      return;
    }
    if (!litersPhoto) {
      setStepError('Tire ou anexe a foto da litragem (bomba) antes de avançar.');
      return;
    }
    if (kmAnalyzing || litersAnalyzing) {
      setStepError('Aguarde a conclusão da leitura das fotos.');
      return;
    }
    setStep(4);
  }

  async function runOcr(dataUrl: string, kind: 'odometer' | 'liters') {
    if (kind === 'odometer') {
      setKmAnalyzing(true);
      setKmOcrError('');
      setKmReading(null);
    } else {
      setLitersAnalyzing(true);
      setLitersOcrError('');
      setLitersReading(null);
    }

    try {
      const { reading } = await analyzePhoto(dataUrl, kind);
      if (kind === 'odometer') setKmReading(reading);
      else setLitersReading(reading);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao ler foto.';
      if (kind === 'odometer') setKmOcrError(msg);
      else setLitersOcrError(msg);
    } finally {
      if (kind === 'odometer') setKmAnalyzing(false);
      else setLitersAnalyzing(false);
    }
  }

  async function handleSelectPhoto(file: File, kind: 'odometer' | 'liters' | 'plate') {
    setStepError('');
    if (kind === 'plate') {
      setPlatePhotoError('');
    }
    try {
      const compressed = await compressImageFile(file);
      if (kind === 'plate') {
        setPlatePhoto(compressed);
        return;
      }
      if (kind === 'odometer') {
        setKmPhoto(compressed);
      } else {
        setLitersPhoto(compressed);
      }
      await runOcr(compressed, kind);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao carregar imagem.';
      if (kind === 'plate') setPlatePhotoError(msg);
      else if (kind === 'odometer') setKmOcrError(msg);
      else setLitersOcrError(msg);
    }
  }

  async function handleRegister() {
    setStepError('');
    if (!plate || !platePhoto || !kmPhoto || !litersPhoto || kmTyped === null || litersTyped === null) {
      setStepError('Verifique se todas as etapas foram preenchidas corretamente.');
      return;
    }
    if (kmAnalyzing || litersAnalyzing) {
      setStepError('Aguarde a conclusão da leitura das fotos.');
      return;
    }

    const finalStartTime = startTime || currentTimeHHMM();
    const finalEndTime = currentTimeHHMM();

    setSubmitting(true);
    try {
      const { record, summary } = await createRecord({
        plate,
        driverName: driverName.trim(),
        startTime: finalStartTime,
        endTime: finalEndTime,
        kmTyped,
        litersTyped,
        kmPhoto,
        litersPhoto,
        platePhoto,
        kmOcr: kmReading,
        litersOcr: litersReading,
        observation: observation.trim(),
      });

      const savedKmPhoto = kmPhoto;
      const savedLitersPhoto = litersPhoto;
      const savedPlatePhoto = platePhoto;

      resetAll();
      onRecordSaved(record, summary, savedKmPhoto, savedLitersPhoto, savedPlatePhoto);
    } catch (err) {
      setStepError(
        err instanceof Error ? err.message : 'Erro ao registrar abastecimento.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  const kmDiffText =
    kmComp.diff === null
      ? ''
      : `${kmComp.diff > 0 ? '+' : ''}${kmComp.diff.toLocaleString('pt-BR')} km`;
  const litersDiffText =
    litersComp.diff === null
      ? ''
      : `${litersComp.diff > 0 ? '+' : ''}${litersComp.diff.toFixed(2).replace('.', ',')} L`;

  // ---------- STEP 0: Start Screen ----------
  if (step === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-2xl p-8 sm:p-12 flex flex-col items-center justify-center text-center">
        <div className="h-14 w-14 rounded-2xl bg-slate-900 text-white flex items-center justify-center mb-5">
          <Play className="h-6 w-6 ml-0.5" fill="currentColor" />
        </div>
        <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
          Pronto para abastecer
        </h2>
        <p className="mt-2 max-w-md text-sm text-slate-600">
          Ao tocar em <strong>Iniciar abastecimento</strong>, o sistema marca automaticamente a hora de início e guia você pelas 4 etapas: placa, dados, fotos e registro.
        </p>

        <button
          type="button"
          onClick={handleStart}
          className="mt-7 h-14 px-8 rounded-xl bg-slate-900 text-white text-base font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2.5 whitespace-nowrap cursor-pointer"
        >
          <Play className="h-5 w-5" fill="currentColor" />
          Iniciar abastecimento
        </button>

        <p className="mt-5 text-xs text-slate-500">
          {plates.length} placas cadastradas · Hora final registrada automaticamente ao concluir
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {/* Progress stepper + captured start time */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <ol className="flex items-center gap-2 sm:gap-4 overflow-x-auto">
          {STEP_LABELS.map((item, idx) => {
            const isActive = step === item.num;
            const isDone = step > item.num;
            return (
              <li key={item.num} className="flex items-center gap-2 sm:gap-4 shrink-0">
                <button
                  type="button"
                  disabled={item.num > step}
                  onClick={() => {
                    if (item.num < step) {
                      setStepError('');
                      setStep(item.num);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${
                    isActive
                      ? 'text-slate-900'
                      : isDone
                        ? 'text-emerald-700 hover:underline cursor-pointer'
                        : 'text-slate-400 cursor-default'
                  }`}
                >
                  <span
                    className={`h-6 w-6 rounded-full flex items-center justify-center font-mono text-[11px] font-bold ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : isDone
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-slate-400'
                    }`}
                  >
                    {item.num}
                  </span>
                  <span>{item.label}</span>
                </button>
                {idx < STEP_LABELS.length - 1 && (
                  <span className="h-px w-4 bg-slate-200 shrink-0" aria-hidden="true" />
                )}
              </li>
            );
          })}
        </ol>

        <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0 text-xs">
          <span className="inline-flex items-center gap-1.5 text-slate-600 tabular-nums">
            <Clock className="h-3.5 w-3.5 text-slate-400" />
            Início: <strong className="font-mono text-slate-900">{startTime}</strong>
          </span>
          <button
            type="button"
            onClick={resetAll}
            className="text-slate-500 hover:text-red-700 font-medium cursor-pointer whitespace-nowrap"
          >
            Cancelar
          </button>
        </div>
      </div>

      {/* STEP 1: Choose Plate */}
      {step === 1 && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                1. Escolha a placa do veículo
              </h2>
              <p className="text-sm text-slate-500 mt-0.5">
                Selecione qual veículo será abastecido agora.
              </p>
            </div>
            {plate && (
              <div className="flex items-center gap-3 self-start sm:self-auto">
                <PlateBadge plate={plate} size="md" />
                {previousKm !== null && (
                  <div className="text-xs text-slate-600">
                    <span className="block text-slate-400">Último KM</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {formatKm(previousKm)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="relative max-w-xs">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={plateSearch}
              onChange={(e) => setPlateSearch(e.target.value)}
              placeholder="Buscar placa..."
              className="w-full h-11 rounded-lg border border-slate-300 bg-slate-50 pl-9 pr-3 text-sm font-mono uppercase text-slate-900 placeholder:normal-case placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:bg-white focus:ring-2 focus:ring-slate-900"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5">
            {filteredPlates.map((p) => {
              const selected = p === plate;
              const lastKm = lastKmByPlate[p];
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setPlate(p);
                    setStepError('');
                  }}
                  className={`min-h-[54px] px-2.5 py-2 rounded-xl flex flex-col items-center justify-center transition-colors cursor-pointer border ${
                    selected
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-900 border-slate-200 hover:border-slate-400 hover:bg-white'
                  }`}
                >
                  <span className="font-mono text-sm font-bold tracking-wide tabular-nums whitespace-nowrap">
                    {formatPlateDisplay(p)}
                  </span>
                  {lastKm !== undefined && (
                    <span
                      className={`text-[10px] font-mono tabular-nums mt-0.5 ${
                        selected ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {formatKm(lastKm)}
                    </span>
                  )}
                </button>
              );
            })}
            {filteredPlates.length === 0 && (
              <p className="col-span-full text-sm text-slate-500 py-4">
                Nenhuma placa encontrada para "{plateSearch}".
              </p>
            )}
          </div>

          {stepError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          <div className="pt-2 flex justify-end">
            <button
              type="button"
              onClick={goToStep2}
              className="h-12 px-6 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
            >
              Continuar
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* STEP 2: Enter Driver, KM, and Liters */}
      {step === 2 && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                2. Digite os dados do abastecimento
              </h2>
              <p className="text-sm text-slate-500 mt-0.5">
                Informe o motorista, a quilometragem e os litros abastecidos.
              </p>
            </div>
            <div className="flex items-center gap-3 self-start sm:self-auto">
              <PlateBadge plate={plate} size="sm" />
              {previousKm !== null && (
                <span className="text-xs text-slate-500 tabular-nums">
                  Anterior: <strong className="font-mono text-slate-800">{formatKm(previousKm)}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="driver-name"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                Nome do motorista
              </label>
              <input
                id="driver-name"
                type="text"
                value={driverName}
                onChange={(e) => setDriverName(e.target.value)}
                placeholder="Ex.: Marcos Pereira"
                className="w-full h-12 rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="km-typed"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                KM digitado
              </label>
              <input
                id="km-typed"
                type="text"
                inputMode="numeric"
                value={kmInput}
                onChange={(e) => setKmInput(e.target.value.replace(/[^\d.]/g, ''))}
                placeholder="Ex.: 707827"
                className="w-full h-12 rounded-lg border border-slate-300 bg-white px-3.5 font-mono text-base font-semibold text-slate-900 tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="liters-typed"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                Litragem digitada (L)
              </label>
              <input
                id="liters-typed"
                type="text"
                inputMode="decimal"
                value={litersInput}
                onChange={(e) =>
                  setLitersInput(e.target.value.replace(/[^\d.,]/g, ''))
                }
                placeholder="Ex.: 166,10"
                className="w-full h-12 rounded-lg border border-slate-300 bg-white px-3.5 font-mono text-base font-semibold text-slate-900 tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>
          </div>

          {kmBelowPrevious && previousKm !== null && (
            <p className="flex items-start gap-1.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Atenção: o KM digitado ({formatKm(kmTyped)}) é menor que o último registrado para esta placa ({formatKm(previousKm)}).
              </span>
            </p>
          )}

          {stepError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          <div className="pt-2 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setStepError('');
                setStep(1);
              }}
              className="h-12 px-5 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </button>
            <button
              type="button"
              onClick={goToStep3}
              className="h-12 px-6 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
            >
              Continuar para fotos
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* STEP 3: Take Photos & AI OCR */}
      {step === 3 && (
        <section className="space-y-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              3. Tire as fotos da placa, KM e litragem
            </h2>
            <p className="text-sm text-slate-500 mt-0.5">
              Fotografe a placa do veículo e os visores de KM e bomba para conferência e geração do comprovante.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <PhotoCaptureCard
              kind="plate"
              title="Foto da Placa (Veículo)"
              hint="Fotografe a placa frontal ou traseira do veículo"
              photoDataUrl={platePhoto}
              ocrError={platePhotoError}
              onSelectFile={(file) => handleSelectPhoto(file, 'plate')}
            />

            <PhotoCaptureCard
              kind="odometer"
              title="Foto do KM (Hodômetro)"
              hint="Fotografe o visor total do painel (ODO)"
              photoDataUrl={kmPhoto}
              analyzing={kmAnalyzing}
              reading={kmReading}
              ocrError={kmOcrError}
              onSelectFile={(file) => handleSelectPhoto(file, 'odometer')}
              onRetryOcr={() => kmPhoto && runOcr(kmPhoto, 'odometer')}
            />

            <PhotoCaptureCard
              kind="liters"
              title="Foto da Litragem (Bomba)"
              hint="Fotografe o número em LITROS (bomba digital ou medidor Bremen)"
              photoDataUrl={litersPhoto}
              analyzing={litersAnalyzing}
              reading={litersReading}
              ocrError={litersOcrError}
              onSelectFile={(file) => handleSelectPhoto(file, 'liters')}
              onRetryOcr={() => litersPhoto && runOcr(litersPhoto, 'liters')}
            />
          </div>

          {stepError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          <div className="pt-2 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setStepError('');
                setStep(2);
              }}
              className="h-12 px-5 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </button>
            <button
              type="button"
              disabled={kmAnalyzing || litersAnalyzing}
              onClick={goToStep4}
              className="h-12 px-6 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60 cursor-pointer"
            >
              {kmAnalyzing || litersAnalyzing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Lendo fotos...
                </>
              ) : (
                <>
                  Revisar e registrar
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </section>
      )}

      {/* STEP 4: Review Comparison & Register (captures endTime automatically!) */}
      {step === 4 && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                4. Conferir e registrar
              </h2>
              <p className="text-sm text-slate-500 mt-0.5">
                Confira o comparativo abaixo. A hora final será salva automaticamente ao registrar.
              </p>
            </div>
            <div
              className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap self-start sm:self-auto ${
                overallStatus === 'conferido'
                  ? 'text-emerald-700'
                  : overallStatus === 'divergente'
                    ? 'text-amber-800'
                    : 'text-slate-600'
              }`}
            >
              {overallStatus === 'conferido' ? (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Tudo conferido</span>
                </>
              ) : overallStatus === 'divergente' ? (
                <>
                  <AlertTriangle className="h-4 w-4" />
                  <span>Divergência detectada</span>
                </>
              ) : (
                <>
                  <HelpCircle className="h-4 w-4" />
                  <span>Revisão manual</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pb-4 border-b border-slate-200">
            <PlateBadge plate={plate} size="md" />
            <div className="text-sm">
              <div className="font-semibold text-slate-900">{driverName}</div>
              <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                Início: <strong className="font-mono text-slate-800">{startTime}</strong> · Final: registrado ao clicar no botão abaixo
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-3 text-left">Item</th>
                  <th className="py-2.5 px-3 text-right">Digitado</th>
                  <th className="py-2.5 px-3 text-right">Lido na foto</th>
                  <th className="py-2.5 pl-3 text-right">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-3.5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                    Quilometragem
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    {formatKm(kmTyped)}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                    {formatKm(kmReading?.detectedValue)}
                  </td>
                  <td className="py-3.5 pl-3 text-right">
                    <StatusCell status={kmComp.status} diffText={kmDiffText} />
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                    Litragem
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    {formatLiters(litersTyped)}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                    {formatLiters(litersReading?.detectedValue)}
                  </td>
                  <td className="py-3.5 pl-3 text-right">
                    <StatusCell status={litersComp.status} diffText={litersDiffText} />
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                    Horário
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    Início: {startTime}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono text-xs text-slate-500 whitespace-nowrap">
                    Fim: ao registrar
                  </td>
                  <td className="py-3.5 pl-3 text-right text-xs text-slate-500 whitespace-nowrap">
                    Automático
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {platePhoto && kmPhoto && litersPhoto && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="overflow-hidden rounded-lg border border-slate-200 aspect-[16/10] bg-slate-100">
                <img
                  src={platePhoto}
                  alt="Foto da Placa"
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </div>
              <div className="overflow-hidden rounded-lg border border-slate-200 aspect-[16/10] bg-slate-100">
                <img
                  src={kmPhoto}
                  alt="Foto do KM"
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </div>
              <div className="overflow-hidden rounded-lg border border-slate-200 aspect-[16/10] bg-slate-100">
                <img
                  src={litersPhoto}
                  alt="Foto da Litragem"
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="observation"
              className="block text-xs font-medium text-slate-600 mb-1.5"
            >
              Observação (opcional)
            </label>
            <input
              id="observation"
              type="text"
              maxLength={300}
              value={observation}
              onChange={(e) => setObservation(e.target.value)}
              placeholder="Ex.: Tanque cheio, reflexo no visor da bomba..."
              className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
            />
          </div>

          {stepError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          <div className="pt-2 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setStepError('');
                setStep(3);
              }}
              className="h-12 px-5 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar às fotos
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleRegister}
              className="h-12 px-7 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Registrando...
                </>
              ) : (
                <>
                  <ClipboardCheck className="h-4 w-4" />
                  Registrar abastecimento
                </>
              )}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

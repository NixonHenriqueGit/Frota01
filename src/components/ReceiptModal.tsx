import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Plus,
  Share2,
  X,
} from 'lucide-react';
import {
  fetchProtectedPhotoDataUrl,
  fetchWhatsAppStatus,
  sendReceiptToWhatsApp,
} from '../lib/api.ts';
import {
  buildWhatsAppDescription,
  dataUrlToFile,
  generateReceiptPng,
} from '../lib/receiptCanvas.ts';
import type { FuelRecord } from '../types.ts';

interface ReceiptModalProps {
  record: FuelRecord;
  initialKmPhoto?: string | null;
  initialLitersPhoto?: string | null;
  initialPlatePhoto?: string | null;
  onClose: () => void;
  onNewRefuel?: () => void;
}

export function ReceiptModal({
  record,
  initialKmPhoto = null,
  initialLitersPhoto = null,
  initialPlatePhoto = null,
  onClose,
  onNewRefuel,
}: ReceiptModalProps) {
  const [pngUrl, setPngUrl] = useState<string | null>(null);
  const [generating, setGenerating] = useState(true);
  const [error, setError] = useState('');
  const [copiedText, setCopiedText] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);
  const [shareFeedback, setShareFeedback] = useState('');
  const [shareTone, setShareTone] = useState<'ok' | 'warn'>('ok');
  const [sendingApi, setSendingApi] = useState(false);
  const [whatsappApiConfigured, setWhatsappApiConfigured] = useState<boolean>(false);

  const whatsappText = useMemo(() => buildWhatsAppDescription(record), [record]);

  useEffect(() => {
    let cancelled = false;
    fetchWhatsAppStatus()
      .then((res) => {
        if (!cancelled) {
          setWhatsappApiConfigured(Boolean(res.configured));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWhatsappApiConfigured(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function build() {
      setGenerating(true);
      setError('');
      try {
        const [kmUrl, litersUrl, plateUrl] = await Promise.all([
          initialKmPhoto
            ? Promise.resolve(initialKmPhoto)
            : record.hasKmPhoto
              ? fetchProtectedPhotoDataUrl(record.id, 'km')
              : Promise.resolve(null),
          initialLitersPhoto
            ? Promise.resolve(initialLitersPhoto)
            : record.hasLitersPhoto
              ? fetchProtectedPhotoDataUrl(record.id, 'liters')
              : Promise.resolve(null),
          initialPlatePhoto
            ? Promise.resolve(initialPlatePhoto)
            : record.hasPlatePhoto
              ? fetchProtectedPhotoDataUrl(record.id, 'plate')
              : Promise.resolve(null),
        ]);

        const rendered = await generateReceiptPng(record, kmUrl, litersUrl, plateUrl);
        if (!cancelled) {
          setPngUrl(rendered);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Não foi possível gerar a imagem do comprovante.'
          );
        }
      } finally {
        if (!cancelled) {
          setGenerating(false);
        }
      }
    }
    build();
    return () => {
      cancelled = true;
    };
  }, [record, initialKmPhoto, initialLitersPhoto, initialPlatePhoto]);

  function downloadPng(): boolean {
    if (!pngUrl) return false;
    const filename = `abastecimento-${record.code}-${record.plate}.png`;
    const link = document.createElement('a');
    link.href = pngUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return true;
  }

  async function copyDescription(): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(whatsappText);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2500);
      return true;
    } catch {
      return false;
    }
  }

  function dataUrlToBlob(dataUrl: string): Blob {
    const [header, base64] = dataUrl.split(',');
    const mimeMatch = /data:(.*?);base64/.exec(header || '');
    const mime = mimeMatch?.[1] || 'image/png';
    const binary = atob(base64 || '');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  async function copyImageToClipboard(
    showFeedback = false
  ): Promise<{ ok: boolean; error?: string }> {
    if (!pngUrl) return { ok: false, error: 'Imagem ainda não gerada.' };

    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
        if (showFeedback) {
          setShareFeedback(
            'Seu navegador não permite copiar imagens automaticamente. Clique com o botão direito no print ao lado → "Copiar imagem".'
          );
        }
        return { ok: false, error: 'ClipboardItem indisponível' };
      }

      const blob = dataUrlToBlob(pngUrl);
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ]);
      setCopiedImage(true);
      setTimeout(() => setCopiedImage(false), 2500);
      if (showFeedback) {
        setShareFeedback(
          'Print copiado! No WhatsApp, aperte Ctrl+V para colar a imagem (o print tem a placa, comparativo e as 3 fotos).'
        );
      }
      return { ok: true };
    } catch (err) {
      const errorName = err instanceof Error ? err.name : 'bloqueado';
      if (showFeedback) {
        setShareFeedback(
          'O navegador bloqueou a cópia automática da imagem. Clique com o botão direito no print ao lado → "Copiar imagem" e cole (Ctrl+V) no WhatsApp.'
        );
      }
      return { ok: false, error: errorName };
    }
  }

  async function handleShareWhatsApp() {
    setShareFeedback('');
    setShareTone('ok');
    if (!pngUrl) return;

    // 0. Server-side WhatsApp API (Evolution API / Z-API): 1 click sends print FIRST, then description directly to group!
    if (whatsappApiConfigured) {
      setSendingApi(true);
      try {
        await sendReceiptToWhatsApp({
          recordId: record.id,
          imageDataUrl: pngUrl,
        });
        setShareTone('ok');
        setShareFeedback(
          'Enviado no grupo do WhatsApp! Print enviado primeiro e descrição logo em seguida.'
        );
      } catch (err) {
        setShareTone('warn');
        setShareFeedback(
          err instanceof Error
            ? err.message
            : 'Erro ao enviar automaticamente para o grupo do WhatsApp.'
        );
      } finally {
        setSendingApi(false);
      }
      return;
    }

    const filename = `abastecimento-${record.code}-${record.plate}.png`;
    const file = dataUrlToFile(pngUrl, filename);
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

    // 1. Mobile browsers: single tap sends print + description directly to WhatsApp (zero download)
    if (
      isMobile &&
      typeof navigator !== 'undefined' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] })
    ) {
      try {
        await navigator.share({
          files: [file],
          title: `Abastecimento ${record.code} - ${record.plate}`,
          text: whatsappText,
        });
        setShareTone('ok');
        setShareFeedback('Comprovante enviado com a descrição embaixo da foto.');
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    // 2. Desktop single click (zero download): copy PNG to clipboard first.
    //    Only open WhatsApp with the draft description if the print was actually copied!
    const copyResult = await copyImageToClipboard(false);
    if (!copyResult.ok) {
      setShareTone('warn');
      setShareFeedback(
        'O navegador bloqueou a cópia automática do print (por isso não abri o WhatsApp só com o texto). Clique com o botão direito na imagem ao lado → "Copiar imagem" e depois use "Copiar descrição".'
      );
      return;
    }

    const waUrl = `https://wa.me/?text=${encodeURIComponent(whatsappText)}`;
    const anchor = document.createElement('a');
    anchor.href = waUrl;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    setShareTone('ok');
    setShareFeedback(
      'Print copiado para a área de transferência! O link do WhatsApp leva só o texto — então, DENTRO do WhatsApp, aperte Ctrl+V antes de enviar para anexar a imagem (placa + comparativo + 3 fotos) junto com a descrição.'
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-slate-200 shrink-0">
          <div>
            <h2
              id="receipt-modal-title"
              className="font-display text-base sm:text-lg font-bold text-slate-900"
            >
              Print do Registro · {record.code}
            </h2>
            <p className="text-xs text-slate-500">
              Imagem pronta com fotos da placa, KM e litragem + comparativo para o grupo do WhatsApp.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="Fechar comprovante"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Preview PNG */}
          <div className="lg:col-span-7 flex flex-col items-center justify-start">
            {generating ? (
              <div className="w-full aspect-[4/5] rounded-xl bg-slate-100 border border-slate-200 flex flex-col items-center justify-center gap-2 text-slate-600">
                <Loader2 className="h-6 w-6 animate-spin" />
                <span className="text-sm font-medium">Gerando print com as fotos...</span>
              </div>
            ) : error ? (
              <div className="w-full rounded-xl bg-red-50 border border-red-200 p-4 text-sm text-red-700">
                {error}
              </div>
            ) : pngUrl ? (
              <img
                src={pngUrl}
                alt={`Comprovante ${record.code}`}
                className="w-full rounded-xl border border-slate-200 bg-slate-50"
              />
            ) : null}
          </div>

          {/* WhatsApp Text & Actions */}
          <div className="lg:col-span-5 flex flex-col gap-4">
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={generating || !pngUrl || sendingApi}
                onClick={handleShareWhatsApp}
                className="w-full h-12 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {sendingApi ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Enviando print e descrição...
                  </>
                ) : (
                  <>
                    <Share2 className="h-4 w-4" />
                    Enviar print com descrição no WhatsApp
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={generating || !pngUrl}
                onClick={() => {
                  downloadPng();
                  setShareFeedback('Print salvo em imagem PNG.');
                }}
                className="w-full h-11 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <Download className="h-4 w-4" />
                Baixar print (PNG)
              </button>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={generating || !pngUrl}
                  onClick={() => copyImageToClipboard(true)}
                  className="w-full h-11 rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-medium hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  {copiedImage ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-600" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <ImageIcon className="h-4 w-4" />
                      Copiar print
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={copyDescription}
                  className="w-full h-11 rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-medium hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedText ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-600" />
                      Copiada
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      Copiar descrição
                    </>
                  )}
                </button>
              </div>
            </div>

            {shareFeedback && (
              <p
                className={`text-xs rounded-lg px-3 py-2.5 leading-relaxed border ${
                  shareTone === 'warn'
                    ? 'text-amber-900 bg-amber-50 border-amber-200'
                    : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                }`}
              >
                {shareFeedback}
              </p>
            )}

            <div className="flex-1 flex flex-col">
              <span className="text-xs font-medium text-slate-600 mb-1.5">
                Descrição (embaixo do print)
              </span>
              <pre className="min-h-[120px] whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 overflow-y-auto">
                {whatsappText}
              </pre>
              <p className="text-[11px] text-slate-500 mt-1.5 leading-snug">
                {whatsappApiConfigured
                  ? 'Envio automático ativo: 1 clique manda o print primeiro e a descrição logo abaixo direto no grupo do WhatsApp.'
                  : 'No celular, toque em enviar para mandar print e descrição direto no WhatsApp. No computador, baixe o PNG ou copie print e descrição.'}
              </p>
            </div>

            {onNewRefuel && (
              <button
                type="button"
                onClick={onNewRefuel}
                className="w-full h-11 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm font-medium hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                Registrar novo abastecimento
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

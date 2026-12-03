import React, { useMemo, useRef, useState } from 'react';
import { X, Send, SlidersHorizontal, ChevronLeft, ChevronRight, CheckCircle2, MessageCircle } from 'lucide-react';
import type { ClientRecord, ConsumptionRecord, PaymentRecord } from '../types';
import { computeStatementWeeks, ddmm } from '../utils/whatsappStatement';

interface Props {
  client: ClientRecord;
  consumptions: ConsumptionRecord[]; // del cliente
  payments: PaymentRecord[]; // del cliente
  today: string;
  onClose: () => void;
  /** selectedMondays undefined = compartir normal */
  onShare: (selectedMondays?: string[]) => void;
}

const money = (c: number) => `S/ ${(c / 100).toFixed(2)}`;

export const ShareStatementModal: React.FC<Props> = ({ client, consumptions, payments, today, onClose, onShare }) => {
  const [mode, setMode] = useState<'menu' | 'custom'>('menu');
  const { weeks } = useMemo(() => computeStatementWeeks(consumptions, payments, today), [consumptions, payments, today]);
  // Más reciente primero; se muestran solo semanas con pedidos
  const cards = useMemo(() => [...weeks].reverse(), [weeks]);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(weeks.filter((w) => w.subtotalCents > 0).map((w) => w.monday))
  );
  const scroller = useRef<HTMLDivElement | null>(null);

  const toggle = (monday: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(monday)) next.delete(monday);
      else next.add(monday);
      return next;
    });
  const scrollBy = (dir: number) => scroller.current?.scrollBy({ left: dir * 180, behavior: 'smooth' });
  const selectedTotal = weeks.filter((w) => selected.has(w.monday)).reduce((s, w) => s + w.subtotalCents, 0);

  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-end sm:items-center justify-center p-2 sm:p-4" onClick={onClose}>
      <div
        className="bg-white w-full max-w-lg rounded-2xl shadow-xl border border-stone-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 bg-emerald-700 text-white">
          <div className="flex items-center gap-2 min-w-0">
            <MessageCircle className="w-5 h-5 shrink-0" />
            <h3 className="font-black text-sm truncate">Compartir cuenta · {client.name}</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-emerald-800" title="Cerrar">
            <X className="w-5 h-5" />
          </button>
        </div>

        {mode === 'menu' ? (
          <div className="p-4 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onShare()}
              className="flex flex-col items-center gap-2 p-4 rounded-2xl border-2 border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 transition-colors"
            >
              <Send className="w-9 h-9 text-emerald-700" />
              <span className="font-black text-sm">Normal</span>
              <span className="text-[11px] text-emerald-800/80 text-center leading-tight">Semanas recientes + cuenta pasada</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('custom')}
              className="flex flex-col items-center gap-2 p-4 rounded-2xl border-2 border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 transition-colors"
            >
              <SlidersHorizontal className="w-9 h-9 text-amber-700" />
              <span className="font-black text-sm">Personalizada</span>
              <span className="text-[11px] text-amber-800/80 text-center leading-tight">Elige las semanas pendientes</span>
            </button>
          </div>
        ) : (
          <div className="p-4 space-y-3">
            {cards.length === 0 ? (
              <p className="text-sm text-stone-500 text-center py-6">Este cliente no tiene pedidos registrados.</p>
            ) : (
              <div className="relative">
                <button type="button" onClick={() => scrollBy(-1)} className="absolute left-0 top-1/2 -translate-y-1/2 z-10 p-1.5 rounded-full bg-white shadow border border-stone-200" title="Anterior">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div ref={scroller} className="flex gap-3 overflow-x-auto snap-x px-8 pb-1 [scrollbar-width:none]">
                  {cards.map((w) => {
                    const cancelado = w.subtotalCents <= 0;
                    const isSel = selected.has(w.monday);
                    return (
                      <button
                        key={w.monday}
                        type="button"
                        disabled={cancelado}
                        onClick={() => toggle(w.monday)}
                        className={`snap-start shrink-0 w-40 min-h-[150px] rounded-xl border-2 p-3 text-left flex flex-col gap-1 transition-colors ${
                          cancelado
                            ? 'border-stone-200 bg-stone-50 text-stone-400 cursor-not-allowed'
                            : isSel
                            ? 'border-emerald-500 bg-emerald-50 text-stone-800'
                            : 'border-stone-300 bg-white text-stone-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1">
                          <span className="font-black text-xs leading-tight">
                            {w.isCurrent ? 'Semana Actual' : `Sem ${ddmm(w.monday)} - ${ddmm(w.saturday)}`}
                          </span>
                          {!cancelado && (
                            <CheckCircle2 className={`w-4 h-4 shrink-0 ${isSel ? 'text-emerald-600' : 'text-stone-300'}`} />
                          )}
                        </div>
                        {cancelado ? (
                          <span className="mt-auto mb-auto text-center font-black tracking-wider text-sm text-emerald-600/70">CANCELADO</span>
                        ) : (
                          <div className="text-[11px] space-y-0.5 mt-1">
                            <div className="flex justify-between"><span>Deuda Semana</span><b>{money(w.deudaCents)}</b></div>
                            {w.abonoCents > 0 && (
                              <div className="flex justify-between text-emerald-700"><span>Abono</span><b>-{money(w.abonoCents)}</b></div>
                            )}
                            <div className="flex justify-between border-t border-stone-200 pt-0.5 text-rose-700"><span>Subtotal</span><b>{money(w.subtotalCents)}</b></div>
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
                <button type="button" onClick={() => scrollBy(1)} className="absolute right-0 top-1/2 -translate-y-1/2 z-10 p-1.5 rounded-full bg-white shadow border border-stone-200" title="Siguiente">
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <button type="button" onClick={() => setMode('menu')} className="text-xs font-bold text-stone-600 px-3 py-2 rounded-xl hover:bg-stone-100">
                Volver
              </button>
              <button
                type="button"
                disabled={selected.size === 0}
                onClick={() => onShare([...selected])}
                className="bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-bold px-4 py-2 rounded-xl flex items-center gap-1.5"
              >
                <Send className="w-4 h-4" />
                Enviar ({money(selectedTotal)})
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

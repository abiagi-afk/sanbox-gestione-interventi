import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Briefcase,
  Check,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { getCachedCommesseCatalog } from '../../lib/commesseCache';
import type { CommessaRecord, CommessaSummaryRow } from '../../types/domain';

interface CommessaPickerModalProps {
  open: boolean;
  initialQuery?: string;
  selectedCommessaCode?: string;
  onSelect: (commessa: CommessaRecord) => void;
  onClose: () => void;
}

const COLOR_SWATCH_CLASSES: Record<string, string> = {
  peacock: 'bg-sky-500',
  blueberry: 'bg-blue-600',
  banana: 'bg-amber-400',
  tomato: 'bg-red-600',
  basil: 'bg-emerald-700',
  grape: 'bg-purple-600',
  flamingo: 'bg-pink-500',
  tangerine: 'bg-orange-500',
  sage: 'bg-emerald-400',
  lavender: 'bg-indigo-400',
  graphite: 'bg-slate-600',
};

const MAX_RENDERED_RESULTS = 60;

export const CommessaPickerModal: React.FC<CommessaPickerModalProps> = ({
  open,
  initialQuery = '',
  selectedCommessaCode = '',
  onSelect,
  onClose,
}) => {
  const { settings } = useApp();

  const [allCommesse, setAllCommesse] = useState<CommessaSummaryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState(initialQuery);
  const [statoErp, setStatoErp] = useState('Rilasciata');
  const [hideClosed, setHideClosed] = useState(true);
  const [committente, setCommittente] = useState('ALL');
  const [gara, setGara] = useState('ALL');
  const [odlCode, setOdlCode] = useState('ALL');
  const [assistente, setAssistente] = useState('ALL');

  const loadCatalog = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const cat = await getCachedCommesseCatalog(forceRefresh);
      setAllCommesse(cat.commesse);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Errore caricamento catalogo commesse.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Carica dal catalogo in cache all'apertura (0 query D1 se già caricato)
  useEffect(() => {
    if (!open) return;
    setQueryInput(initialQuery);
    setStatoErp('Rilasciata');
    setHideClosed(true);
    setCommittente('ALL');
    setGara('ALL');
    setOdlCode('ALL');
    setAssistente('ALL');
    void loadCatalog(false);
  }, [open, initialQuery, loadCatalog]);

  // Chiusura rapida con Esc
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const matchRow = useCallback(
    (
      c: CommessaSummaryRow,
      exclude?: 'committente' | 'gara' | 'odl' | 'assistente'
    ) => {
      if (statoErp !== 'ALL' && c.statoErp !== statoErp) return false;
      if (hideClosed && c.statoPortale === 'chiusa') return false;
      if (
        exclude !== 'committente' &&
        committente !== 'ALL' &&
        c.ragioneSociale !== committente
      ) {
        return false;
      }
      if (exclude !== 'gara' && gara !== 'ALL' && c.garaAppalto !== gara) {
        return false;
      }
      if (exclude !== 'odl' && odlCode !== 'ALL' && c.odlCode !== odlCode) {
        return false;
      }
      if (
        exclude !== 'assistente' &&
        assistente !== 'ALL' &&
        c.assistenteNome !== assistente
      ) {
        return false;
      }
      const q = queryInput.trim().toLowerCase();
      if (!q) return true;
      return (
        c.commessaCode.toLowerCase().includes(q) ||
        c.descrizione.toLowerCase().includes(q) ||
        c.odlCode.toLowerCase().includes(q) ||
        c.garaAppalto.toLowerCase().includes(q) ||
        c.ragioneSociale.toLowerCase().includes(q) ||
        c.assistenteNome.toLowerCase().includes(q)
      );
    },
    [statoErp, hideClosed, committente, gara, odlCode, assistente, queryInput]
  );

  // Filtri a cascata istantanei in memoria (0 letture D1)
  const facetCommittenti = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchRow(c, 'committente'))
            .map((c) => c.ragioneSociale)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchRow]
  );

  const facetGare = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchRow(c, 'gara'))
            .map((c) => c.garaAppalto)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchRow]
  );

  const facetOdl = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchRow(c, 'odl'))
            .map((c) => c.odlCode)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchRow]
  );

  const facetAssistenti = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchRow(c, 'assistente'))
            .map((c) => c.assistenteNome)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchRow]
  );

  const matchedAll = useMemo(
    () => allCommesse.filter((c) => matchRow(c)),
    [allCommesse, matchRow]
  );

  const displayedResults = useMemo(
    () => matchedAll.slice(0, MAX_RENDERED_RESULTS),
    [matchedAll]
  );

  const handleReset = () => {
    setQueryInput('');
    setStatoErp('Rilasciata');
    setHideClosed(true);
    setCommittente('ALL');
    setGara('ALL');
    setOdlCode('ALL');
    setAssistente('ALL');
  };

  if (!open) return null;

  const cleanSelected = selectedCommessaCode.trim().toUpperCase();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[86vh] flex flex-col rounded-xl bg-white border border-slate-200 shadow-2xl overflow-hidden animate-fluid-pop"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Briefcase className="w-4 h-4 text-slate-700 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900 truncate">
                Seleziona commessa dal portale
              </h3>
              <p className="text-[11px] text-slate-500 truncate">
                Ricerca locale istantanea (0 query D1) · Imposta codice, descrizione e colore operatore dell&apos;OL.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadCatalog(true)}
              className="w-8 h-8 rounded-lg border border-slate-300 bg-white flex items-center justify-center text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
              title="Ricarica catalogo aggiornato da Cloudflare D1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg border border-slate-300 bg-white flex items-center justify-center text-slate-600 hover:bg-slate-50 cursor-pointer"
              title="Chiudi"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Barra ricerca globale + filtri a cascata */}
        <div className="shrink-0 p-4 border-b border-slate-200 bg-white space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                autoFocus
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Cerca Nr. commessa, descrizione, ODL, gara, committente o assistente..."
                className="w-full min-h-[38px] pl-9 pr-8 py-1.5 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
              />
              {queryInput && (
                <button
                  type="button"
                  onClick={() => setQueryInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={statoErp}
              onChange={(e) => setStatoErp(e.target.value)}
              className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900"
              title="Stato gestionale (ERP)"
            >
              <option value="Rilasciata">Stato ERP: Rilasciata</option>
              <option value="Aperta">Stato ERP: Aperta</option>
              <option value="Terminata">Stato ERP: Terminata</option>
              <option value="ALL">Stato ERP: Tutti</option>
            </select>

            <label className="inline-flex items-center gap-1.5 min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideClosed}
                onChange={(e) => setHideClosed(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 text-slate-900"
              />
              <span>Nascondi chiuse</span>
            </label>

            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              title="Ripristina filtri"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <select
              value={committente}
              onChange={(e) => setCommittente(e.target.value)}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
            >
              <option value="ALL">
                Committente: Tutti ({facetCommittenti.length})
              </option>
              {facetCommittenti.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>

            <select
              value={gara}
              onChange={(e) => setGara(e.target.value)}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-800"
            >
              <option value="ALL">Gara: Tutte ({facetGare.length})</option>
              {facetGare.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>

            <select
              value={odlCode}
              onChange={(e) => setOdlCode(e.target.value)}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-800"
            >
              <option value="ALL">ODL: Tutti ({facetOdl.length})</option>
              {facetOdl.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>

            <select
              value={assistente}
              onChange={(e) => setAssistente(e.target.value)}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
            >
              <option value="ALL">
                Assistente: Tutti ({facetAssistenti.length})
              </option>
              {facetAssistenti.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Lista risultati */}
        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
          {errorMsg ? (
            <div className="p-8 text-center text-xs text-red-700">
              {errorMsg}
            </div>
          ) : loading && allCommesse.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Caricamento catalogo commesse in cache...</span>
            </div>
          ) : displayedResults.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-xs font-semibold text-slate-800">
                Nessuna commessa corrisponde ai filtri attuali
              </p>
              <p className="text-[11px] text-slate-500">
                Prova a cambiare la parola cercata, deselezionare &quot;Nascondi chiuse&quot; o passare Stato ERP a &quot;Tutti&quot;.
              </p>
            </div>
          ) : (
            displayedResults.map((item) => {
              const isSelected =
                Boolean(cleanSelected) &&
                item.commessaCode.toUpperCase() === cleanSelected;
              const swatchClass =
                COLOR_SWATCH_CLASSES[item.colorId || 'peacock'] || 'bg-sky-500';
              const opLabel =
                settings.operatorColorLabels?.[item.colorId || 'peacock'] || '';

              return (
                <button
                  key={item.commessaCode}
                  type="button"
                  onClick={() => {
                    onSelect(item);
                    onClose();
                  }}
                  className={`w-full px-4 py-3 text-left transition-colors cursor-pointer flex items-start justify-between gap-3 ${
                    isSelected
                      ? 'bg-slate-100 hover:bg-slate-200/70'
                      : 'bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${swatchClass}`}
                        title={opLabel || item.colorId}
                      />
                      <span className="font-mono text-xs font-bold text-slate-900">
                        {item.commessaCode}
                      </span>
                      {item.odlCode && (
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                          ODL {item.odlCode}
                          {item.odlTipo ? ` · ${item.odlTipo}` : ''}
                        </span>
                      )}
                      {opLabel && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-700 font-semibold">
                          {opLabel}
                        </span>
                      )}
                      {item.garaAppalto && (
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-600">
                          {item.garaAppalto}
                        </span>
                      )}
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">
                        {item.statoErp}
                      </span>
                    </div>

                    <p className="text-xs font-semibold text-slate-900">
                      {item.descrizione || 'Nessuna descrizione dal gestionale'}
                    </p>

                    <p className="text-[11px] text-slate-500 truncate">
                      {item.ragioneSociale || 'Committente n.d.'}
                      {item.assistenteNome
                        ? ` · Assistente: ${item.assistenteNome}`
                        : ''}
                    </p>
                  </div>

                  <div className="shrink-0 flex items-center gap-1 pt-0.5">
                    {isSelected ? (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-900 text-white text-[11px] font-semibold">
                        <Check className="w-3 h-3" />
                        <span>Selezionata</span>
                      </span>
                    ) : (
                      <span className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-[11px] font-semibold text-slate-800">
                        Usa
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer informativo */}
        <div className="shrink-0 px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span className="font-mono tabular-nums">
            {loading && allCommesse.length === 0
              ? 'Caricamento...'
              : `Mostrati ${displayedResults.length} di ${matchedAll.length} risultati (${allCommesse.length} in cache locale)`}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
          >
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
};
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Filter, Search, X } from 'lucide-react';

export interface ExcelFilterOption {
  value: string;
  label: string;
}

interface ExcelColumnFilterProps {
  label: string;
  align?: 'left' | 'right';
  // Filtro principale a scelta multipla (valori separati da '||', oppure 'ALL')
  selectedValue?: string;
  options?: ExcelFilterOption[];
  allLabel?: string;
  onSelectValue?: (val: string) => void;
  // Filtro testo opzionale ("Contiene...")
  textValue?: string;
  textPlaceholder?: string;
  onTextChange?: (val: string) => void;
  // Secondo filtro opzionale multi-selezione (es. Stato ERP, Tipo ODL, Settore)
  secondaryLabel?: string;
  secondaryValue?: string;
  secondaryOptions?: ExcelFilterOption[];
  secondaryAllLabel?: string;
  onSecondaryChange?: (val: string) => void;
}

const MULTI_SEP = '||';
const MAX_MULTI_SELECT = 40;

function parseMultiValue(raw?: string): string[] {
  if (!raw || raw === 'ALL') return [];
  return raw
    .split(MULTI_SEP)
    .map((s) => s.trim())
    .filter((s) => s && s !== 'ALL');
}

function encodeMultiValue(
  selected: Set<string>,
  allOptions?: ExcelFilterOption[]
): string {
  if (selected.size === 0) return 'ALL';
  if (
    allOptions &&
    allOptions.length > 0 &&
    selected.size >= allOptions.length &&
    allOptions.every((o) => selected.has(o.value))
  ) {
    return 'ALL';
  }
  return Array.from(selected).slice(0, MAX_MULTI_SELECT).join(MULTI_SEP);
}

export const ExcelColumnFilter: React.FC<ExcelColumnFilterProps> = ({
  label,
  align = 'left',
  selectedValue,
  options,
  allLabel = 'Tutti',
  onSelectValue,
  textValue,
  textPlaceholder = 'Filtra testo...',
  onTextChange,
  secondaryLabel,
  secondaryValue,
  secondaryOptions,
  secondaryAllLabel = 'Tutti',
  onSecondaryChange,
}) => {
  const [open, setOpen] = useState(false);
  const [optionSearch, setOptionSearch] = useState('');
  const [localText, setLocalText] = useState(textValue || '');
  const [draftPrimary, setDraftPrimary] = useState<Set<string>>(() => new Set());
  const [draftSecondary, setDraftSecondary] = useState<Set<string>>(
    () => new Set()
  );
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const activePrimaryList = useMemo(
    () => parseMultiValue(selectedValue),
    [selectedValue]
  );
  const activeSecondaryList = useMemo(
    () => parseMultiValue(secondaryValue),
    [secondaryValue]
  );
  const isTextActive = Boolean((textValue || '').trim());
  const totalSelectedCount =
    activePrimaryList.length + activeSecondaryList.length;
  const isActive = totalSelectedCount > 0 || isTextActive;

  // Allinea lo stato di bozza ogni volta che si apre il popover
  const handleToggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setOptionSearch('');
        setLocalText(textValue || '');
        setDraftPrimary(new Set(activePrimaryList));
        setDraftSecondary(new Set(activeSecondaryList));
      }
      return next;
    });
  };

  const updatePosition = () => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const POPOVER_W = 280;
    const MARGIN = 12;
    const left = Math.max(
      MARGIN,
      Math.min(rect.left, window.innerWidth - POPOVER_W - MARGIN)
    );
    const top = Math.min(rect.bottom + 6, window.innerHeight - 400);
    setPopoverPos({ top: Math.max(MARGIN, top), left });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        popoverRef.current?.contains(target) ||
        buttonRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  // Include eventuali valori già spuntati anche se temporaneamente fuori dalla lista cascata
  const mergedOptions = useMemo(() => {
    if (!options) return [];
    const seen = new Set(options.map((o) => o.value));
    const extras: ExcelFilterOption[] = [];
    for (const v of draftPrimary) {
      if (!seen.has(v)) {
        extras.push({ value: v, label: v });
      }
    }
    return [...extras, ...options];
  }, [options, draftPrimary]);

  const filteredOptions = useMemo(() => {
    const q = optionSearch.trim().toLowerCase();
    if (!q) return mergedOptions;
    return mergedOptions.filter(
      (o) =>
        o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
    );
  }, [mergedOptions, optionSearch]);

  const togglePrimary = (val: string) => {
    setDraftPrimary((prev) => {
      const next = new Set(prev);
      if (next.has(val)) {
        next.delete(val);
      } else if (next.size < MAX_MULTI_SELECT) {
        next.add(val);
      }
      return next;
    });
  };

  const toggleSecondary = (val: string) => {
    setDraftSecondary((prev) => {
      const next = new Set(prev);
      if (next.has(val)) {
        next.delete(val);
      } else if (next.size < MAX_MULTI_SELECT) {
        next.add(val);
      }
      return next;
    });
  };

  const handleApply = () => {
    if (onSelectValue) {
      const encoded = encodeMultiValue(draftPrimary, options);
      if (encoded !== (selectedValue || 'ALL')) {
        onSelectValue(encoded);
      }
    }
    if (onSecondaryChange) {
      const encodedSec = encodeMultiValue(draftSecondary, secondaryOptions);
      if (encodedSec !== (secondaryValue || 'ALL')) {
        onSecondaryChange(encodedSec);
      }
    }
    if (onTextChange) {
      const cleanTxt = localText.trim();
      if (cleanTxt !== (textValue || '')) {
        onTextChange(cleanTxt);
      }
    }
    setOpen(false);
  };

  const handleClearAll = () => {
    if (onSelectValue && (selectedValue || 'ALL') !== 'ALL') {
      onSelectValue('ALL');
    }
    if (onSecondaryChange && (secondaryValue || 'ALL') !== 'ALL') {
      onSecondaryChange('ALL');
    }
    if (onTextChange && (textValue || '') !== '') {
      setLocalText('');
      onTextChange('');
    }
    setDraftPrimary(new Set());
    setDraftSecondary(new Set());
    setOptionSearch('');
    setOpen(false);
  };

  return (
    <div
      className={`inline-flex items-center gap-1.5 ${
        align === 'right' ? 'justify-end' : 'justify-start'
      }`}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={handleToggleOpen}
        className={`inline-flex items-center gap-1.5 px-1.5 py-1 -mx-1.5 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
          isActive
            ? 'bg-slate-900 text-white hover:bg-slate-800'
            : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
        }`}
        title={`Filtra colonna ${label}`}
      >
        <span>{label}</span>
        {totalSelectedCount > 1 && (
          <span className="px-1 rounded bg-white/20 text-[10px] font-mono tabular-nums">
            {totalSelectedCount}
          </span>
        )}
        {isActive ? (
          <Filter className="w-3 h-3 shrink-0" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 opacity-60 shrink-0" />
        )}
      </button>

      {open && (
        <div
          ref={popoverRef}
          style={{ top: `${popoverPos.top}px`, left: `${popoverPos.left}px` }}
          className="fixed z-50 w-[280px] rounded-xl bg-white border border-slate-300 shadow-xl p-3 text-left font-normal text-slate-900 space-y-2.5"
        >
          {/* Header popover */}
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100">
            <span className="text-[11px] font-semibold text-slate-800 truncate">
              Filtra: {label}
            </span>
            <div className="flex items-center gap-1.5">
              {isActive && (
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="text-[10px] font-semibold text-red-700 hover:underline px-1 cursor-pointer"
                >
                  Pulisci
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="w-5 h-5 rounded flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Filtro testo "Contiene..." */}
          {onTextChange && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                autoFocus={!options}
                value={localText}
                onChange={(e) => setLocalText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApply();
                  }
                }}
                placeholder={textPlaceholder}
                className="w-full min-h-[32px] pl-8 pr-7 py-1 rounded-lg border border-slate-300 text-xs text-slate-900"
              />
              {localText && (
                <button
                  type="button"
                  onClick={() => setLocalText('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {/* Secondo filtro multi-selezione (es. Stato ERP / Tipo ODL / Settore) */}
          {secondaryOptions && onSecondaryChange && (
            <div className="space-y-1 pt-1 border-t border-slate-100 first:border-t-0 first:pt-0">
              {secondaryLabel && (
                <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
                  {secondaryLabel} (multi-scelta)
                </div>
              )}
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setDraftSecondary(new Set())}
                  className={`px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${
                    draftSecondary.size === 0
                      ? 'bg-slate-900 text-white border-slate-950'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {secondaryAllLabel}
                </button>
                {secondaryOptions.map((opt) => {
                  const sel = draftSecondary.has(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => toggleSecondary(opt.value)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${
                        sel
                          ? 'bg-slate-900 text-white border-slate-950'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {sel && <Check className="w-3 h-3 shrink-0" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Lista checkbox stile Excel */}
          {options && onSelectValue && (
            <div className="space-y-1.5 pt-1 border-t border-slate-100 first:border-t-0 first:pt-0">
              {mergedOptions.length > 5 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    autoFocus
                    value={optionSearch}
                    onChange={(e) => setOptionSearch(e.target.value)}
                    placeholder={`Cerca tra ${mergedOptions.length} valori...`}
                    className="w-full min-h-[30px] pl-8 pr-2 py-1 rounded-lg border border-slate-300 text-xs text-slate-900"
                  />
                </div>
              )}

              {/* Azioni rapide stile Excel */}
              <div className="flex items-center justify-between gap-2 text-[10px] px-0.5">
                <span className="font-mono text-slate-500 tabular-nums">
                  {draftPrimary.size === 0
                    ? allLabel
                    : `${draftPrimary.size} selezionat${
                        draftPrimary.size === 1 ? 'o' : 'i'
                      }`}
                </span>
                <div className="flex items-center gap-2">
                  {optionSearch.trim() && filteredOptions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftPrimary((prev) => {
                          const next = new Set(prev);
                          for (const o of filteredOptions) {
                            if (next.size >= MAX_MULTI_SELECT) break;
                            next.add(o.value);
                          }
                          return next;
                        });
                      }}
                      className="font-semibold text-slate-700 hover:text-slate-950 underline cursor-pointer"
                    >
                      Spunta visibili
                    </button>
                  )}
                  {draftPrimary.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setDraftPrimary(new Set())}
                      className="font-semibold text-slate-600 hover:text-slate-950 underline cursor-pointer"
                    >
                      Tutti
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {filteredOptions.length === 0 ? (
                  <div className="px-2.5 py-3 text-center text-[11px] text-slate-400">
                    Nessun valore disponibile
                  </div>
                ) : (
                  filteredOptions.map((opt) => {
                    const checked = draftPrimary.has(opt.value);
                    return (
                      <label
                        key={opt.value}
                        onDoubleClick={(e) => {
                          e.preventDefault();
                          onSelectValue(opt.value);
                          setOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center gap-2 cursor-pointer select-none ${
                          checked
                            ? 'bg-slate-100 font-semibold text-slate-900'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                        title={`${opt.label} (doppio clic per filtrare solo questo)`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePrimary(opt.value)}
                          className="w-3.5 h-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 shrink-0 cursor-pointer"
                        />
                        <span className="truncate flex-1">{opt.label}</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Footer unico con Applica (1 sola query a D1) */}
          <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Annulla
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="min-h-[30px] px-3 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800 cursor-pointer"
            >
              Applica
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
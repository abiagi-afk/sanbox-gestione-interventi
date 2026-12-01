import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Briefcase,
  CalendarPlus,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileSpreadsheet,
  FolderKanban,
  Package,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  bulkUpdateCommesseAdmin,
  bulkUpdateOdlAdmin,
  deleteWorkOrder,
  fetchCommessaDetail,
  fetchCommesseHashes,
  fetchOdlHashes,
  importCommesseDeltaBatch,
  importOdlDeltaBatch,
  updateCommessaAdminFields,
  upsertWorkOrder,
} from '../../lib/firestoreService';
import {
  getCachedCommesseCatalog,
  invalidateCommesseCatalogCache,
} from '../../lib/commesseCache';
import {
  computeCommesseImportDelta,
  computeOdlImportDelta,
  parseCommesseXlsxFile,
  parseOdlXlsxFile,
  type ParsedCommessaImportRow,
} from '../../lib/xlsxCommesseParser';
import { formatDateIt, formatTimeIt } from '../../lib/exportUtils';
import {
  COMMESSA_STATI_PORTALE,
  COMMESSA_STATO_PORTALE_LABELS,
  type CommessaDetailPayload,
  type CommessaStatoPortale,
  type CommessaSummaryRow,
  type OdlRecord,
  type OdlSummaryRow,
  type TaskColorId,
  type WorkOrder,
} from '../../types/domain';
import { StatusIndicator } from '../StatusIndicator';
import { TaskColorPicker } from '../TaskColorPicker';
import { ExcelColumnFilter } from './ExcelColumnFilter';

export interface PlanTaskFromCommessaPayload {
  commessaCode: string;
  descrizione: string;
  colorId?: TaskColorId;
  workOrderId?: string;
}

interface AdminCommesseViewProps {
  onPlanTaskFromCommessa?: (payload: PlanTaskFromCommessaPayload) => void;
}

type ActiveTab = 'commesse' | 'odl';
type ImportMode = 'commesse' | 'odl' | null;

const IMPORT_CHUNK_SIZE = 150;
const PAGE_SIZE = 50;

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

function formatHours(hours: number): string {
  if (!hours) return '0 h';
  return `${Math.round(hours * 10) / 10} h`;
}

function getStatoPortaleBadgeClass(stato: CommessaStatoPortale): string {
  switch (stato) {
    case 'in_corso':
      return 'bg-sky-50 text-sky-900 border-sky-200';
    case 'sospesa':
      return 'bg-amber-50 text-amber-900 border-amber-200';
    case 'chiusa':
      return 'bg-emerald-50 text-emerald-900 border-emerald-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function matchesMulti(filterVal: string, itemVal: string): boolean {
  if (!filterVal || filterVal === 'ALL') return true;
  const selected = filterVal.split('||').filter(Boolean);
  return selected.length === 0 || selected.includes(itemVal);
}

export const AdminCommesseView: React.FC<AdminCommesseViewProps> = ({
  onPlanTaskFromCommessa,
}) => {
  const { settings, showToast } = useApp();

  const [activeTab, setActiveTab] = useState<ActiveTab>('commesse');

  // Catalogo unico in cache (1 sola lettura D1 per sessione!)
  const [allCommesse, setAllCommesse] = useState<CommessaSummaryRow[]>([]);
  const [allOdl, setAllOdl] = useState<OdlSummaryRow[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  // Stato filtri Commesse (default: Stato ERP = Rilasciata)
  const [searchInput, setSearchInput] = useState('');
  const [commessaCodeQ, setCommessaCodeQ] = useState('');
  const [descrizioneQ, setDescrizioneQ] = useState('');
  const [statoErpFilter, setStatoErpFilter] = useState('Rilasciata');
  const [committenteFilter, setCommittenteFilter] = useState('ALL');
  const [garaFilter, setGaraFilter] = useState('ALL');
  const [odlFilter, setOdlFilter] = useState('ALL');
  const [assistenteFilter, setAssistenteFilter] = useState('ALL');
  const [odlTipoFilter, setOdlTipoFilter] = useState('ALL');
  const [settoreFilter, setSettoreFilter] = useState('ALL');
  const [statoPortaleFilter, setStatoPortaleFilter] = useState('ALL');
  const [onlyWithActivity, setOnlyWithActivity] = useState(false);
  const [page, setPage] = useState(1);

  // Stato filtri ODL
  const [odlSearch, setOdlSearch] = useState('');
  const [odlColCodeQ, setOdlColCodeQ] = useState('');
  const [odlColDescQ, setOdlColDescQ] = useState('');
  const [odlTabTipo, setOdlTabTipo] = useState('ALL');
  const [odlTabGara, setOdlTabGara] = useState('ALL');
  const [odlTabCommittente, setOdlTabCommittente] = useState('ALL');
  const [odlTabSettore, setOdlTabSettore] = useState('ALL');
  const [odlTabStatoPortale, setOdlTabStatoPortale] = useState('ALL');
  const [odlTabOnlyActivity, setOdlTabOnlyActivity] = useState(false);

  // Selezione multipla per azioni cumulative (Commesse & ODL)
  const [selectedCommessaCodes, setSelectedCommessaCodes] = useState<Set<string>>(
    () => new Set()
  );
  const [selectedOdlCodes, setSelectedOdlCodes] = useState<Set<string>>(
    () => new Set()
  );
  const [bulkColorPickerOpen, setBulkColorPickerOpen] = useState(false);
  const [bulkDraftColor, setBulkDraftColor] = useState<TaskColorId>('peacock');
  const [propagateOdlToCommesse, setPropagateOdlToCommesse] = useState(true);
  const [executingBulk, setExecutingBulk] = useState(false);

  // Modale Import XLSX
  const [importMode, setImportMode] = useState<ImportMode>(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [importingToD1, setImportingToD1] = useState(false);
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [includeNewTerminated, setIncludeNewTerminated] = useState(false);
  const [existingHashesCache, setExistingHashesCache] = useState<
    Record<string, string>
  >({});
  const [parsedCommesseRows, setParsedCommesseRows] = useState<
    ParsedCommessaImportRow[]
  >([]);
  const [parsedOdlRows, setParsedOdlRows] = useState<OdlRecord[]>([]);
  const [selectedFileName, setSelectedFileName] = useState('');

  // Fascicolo Dettaglio Commessa
  const [detailCode, setDetailCode] = useState<string | null>(null);
  const [detailData, setDetailData] = useState<CommessaDetailPayload | null>(
    null
  );
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [editStatoPortale, setEditStatoPortale] =
    useState<CommessaStatoPortale>('da_pianificare');
  const [editColorId, setEditColorId] = useState<TaskColorId>('peacock');
  const [editNoteAdmin, setEditNoteAdmin] = useState('');
  const [savingAdminFields, setSavingAdminFields] = useState(false);

  // Form Lavorazione interna (100% Admin)
  const [woFormOpen, setWoFormOpen] = useState(false);
  const [editingWo, setEditingWo] = useState<WorkOrder | null>(null);
  const [woTitolo, setWoTitolo] = useState('');
  const [woTk, setWoTk] = useState('');
  const [woSito, setWoSito] = useState('');
  const [woStato, setWoStato] = useState<CommessaStatoPortale>('da_pianificare');
  const [woNote, setWoNote] = useState('');
  const [savingWo, setSavingWo] = useState(false);

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      setLoadingCatalog(true);
      try {
        const data = await getCachedCommesseCatalog(forceRefresh);
        setAllCommesse(data.commesse);
        setAllOdl(data.odl);
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Errore caricamento catalogo commesse e ODL.',
          'error'
        );
      } finally {
        setLoadingCatalog(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  // =========================================================================
  // FILTRI EXCEL A CASCATA IN MEMORIA — COMMESSE (0 QUERY D1!)
  // =========================================================================
  const matchCommessa = useCallback(
    (
      c: CommessaSummaryRow,
      exclude?:
        | 'statoErp'
        | 'odlCode'
        | 'odlTipo'
        | 'gara'
        | 'committente'
        | 'settore'
        | 'assistente'
        | 'statoPortale'
    ) => {
      if (
        exclude !== 'statoErp' &&
        !matchesMulti(statoErpFilter, c.statoErp)
      ) {
        return false;
      }
      if (exclude !== 'odlCode' && !matchesMulti(odlFilter, c.odlCode)) {
        return false;
      }
      if (
        exclude !== 'odlTipo' &&
        !matchesMulti(odlTipoFilter, c.odlTipo || '')
      ) {
        return false;
      }
      if (exclude !== 'gara' && !matchesMulti(garaFilter, c.garaAppalto)) {
        return false;
      }
      if (
        exclude !== 'committente' &&
        !matchesMulti(committenteFilter, c.ragioneSociale)
      ) {
        return false;
      }
      if (
        exclude !== 'settore' &&
        !matchesMulti(settoreFilter, c.odlSettoreBusiness || '')
      ) {
        return false;
      }
      if (
        exclude !== 'assistente' &&
        !matchesMulti(assistenteFilter, c.assistenteNome)
      ) {
        return false;
      }
      if (
        exclude !== 'statoPortale' &&
        !matchesMulti(statoPortaleFilter, c.statoPortale)
      ) {
        return false;
      }
      if (onlyWithActivity && c.usciteTotali === 0) return false;
      if (
        commessaCodeQ &&
        !c.commessaCode.toLowerCase().includes(commessaCodeQ.toLowerCase())
      ) {
        return false;
      }
      if (
        descrizioneQ &&
        !c.descrizione.toLowerCase().includes(descrizioneQ.toLowerCase())
      ) {
        return false;
      }
      const q = searchInput.trim().toLowerCase();
      if (!q) return true;
      return (
        c.commessaCode.toLowerCase().includes(q) ||
        c.descrizione.toLowerCase().includes(q) ||
        c.odlCode.toLowerCase().includes(q) ||
        c.garaAppalto.toLowerCase().includes(q) ||
        c.ragioneSociale.toLowerCase().includes(q) ||
        c.assistenteNome.toLowerCase().includes(q) ||
        c.noteAdmin.toLowerCase().includes(q)
      );
    },
    [
      statoErpFilter,
      odlFilter,
      odlTipoFilter,
      garaFilter,
      committenteFilter,
      settoreFilter,
      assistenteFilter,
      statoPortaleFilter,
      onlyWithActivity,
      commessaCodeQ,
      descrizioneQ,
      searchInput,
    ]
  );

  const filteredCommesse = useMemo(
    () => allCommesse.filter((c) => matchCommessa(c)),
    [allCommesse, matchCommessa]
  );

  const totalPages = Math.max(1, Math.ceil(filteredCommesse.length / PAGE_SIZE));

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const pagedCommesse = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredCommesse.slice(start, start + PAGE_SIZE);
  }, [filteredCommesse, page]);

  // Tendine a cascata calcolate istantaneamente in memoria
  const commFacetStatiErp = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'statoErp'))
            .map((c) => c.statoErp)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetOdlCodes = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'odlCode'))
            .map((c) => c.odlCode)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetOdlTipi = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'odlTipo'))
            .map((c) => c.odlTipo || '')
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetGare = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'gara'))
            .map((c) => c.garaAppalto)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetCommittenti = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'committente'))
            .map((c) => c.ragioneSociale)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetSettori = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'settore'))
            .map((c) => c.odlSettoreBusiness || '')
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetAssistenti = useMemo(
    () =>
      Array.from(
        new Set(
          allCommesse
            .filter((c) => matchCommessa(c, 'assistente'))
            .map((c) => c.assistenteNome)
            .filter(Boolean)
        )
      ).sort(),
    [allCommesse, matchCommessa]
  );
  const commFacetStatiPortale = useMemo(() => {
    const present = new Set(
      allCommesse
        .filter((c) => matchCommessa(c, 'statoPortale'))
        .map((c) => c.statoPortale)
    );
    return COMMESSA_STATI_PORTALE.filter((s) => present.has(s));
  }, [allCommesse, matchCommessa]);

  // =========================================================================
  // FILTRI EXCEL A CASCATA IN MEMORIA — ORDINI DI LAVORO (ODL)
  // =========================================================================
  const matchOdlItem = useCallback(
    (
      o: OdlSummaryRow,
      exclude?: 'tipo' | 'gara' | 'committente' | 'settore' | 'statoPortale'
    ) => {
      if (exclude !== 'tipo' && !matchesMulti(odlTabTipo, o.tipo)) return false;
      if (exclude !== 'gara' && !matchesMulti(odlTabGara, o.garaAppalto))
        return false;
      if (
        exclude !== 'committente' &&
        !matchesMulti(odlTabCommittente, o.ragioneSociale)
      )
        return false;
      if (
        exclude !== 'settore' &&
        !matchesMulti(odlTabSettore, o.settoreBusiness)
      )
        return false;
      if (
        exclude !== 'statoPortale' &&
        !matchesMulti(odlTabStatoPortale, o.statoPortale || 'in_corso')
      )
        return false;
      if (odlTabOnlyActivity && o.usciteTotali === 0) return false;
      if (
        odlColCodeQ &&
        !o.odlCode.toLowerCase().includes(odlColCodeQ.toLowerCase())
      )
        return false;
      if (
        odlColDescQ &&
        !o.descrizione.toLowerCase().includes(odlColDescQ.toLowerCase())
      )
        return false;

      const q = odlSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        o.odlCode.toLowerCase().includes(q) ||
        o.descrizione.toLowerCase().includes(q) ||
        o.garaAppalto.toLowerCase().includes(q) ||
        o.ragioneSociale.toLowerCase().includes(q) ||
        o.tipologiaTecnica.toLowerCase().includes(q) ||
        o.settoreBusiness.toLowerCase().includes(q)
      );
    },
    [
      odlTabTipo,
      odlTabGara,
      odlTabCommittente,
      odlTabSettore,
      odlTabStatoPortale,
      odlTabOnlyActivity,
      odlColCodeQ,
      odlColDescQ,
      odlSearch,
    ]
  );

  const filteredOdlItems = useMemo(
    () => allOdl.filter((o) => matchOdlItem(o)),
    [allOdl, matchOdlItem]
  );

  const odlFacetTipi = useMemo(
    () =>
      Array.from(
        new Set(
          allOdl
            .filter((o) => matchOdlItem(o, 'tipo'))
            .map((o) => o.tipo)
            .filter(Boolean)
        )
      ).sort(),
    [allOdl, matchOdlItem]
  );
  const odlFacetGare = useMemo(
    () =>
      Array.from(
        new Set(
          allOdl
            .filter((o) => matchOdlItem(o, 'gara'))
            .map((o) => o.garaAppalto)
            .filter(Boolean)
        )
      ).sort(),
    [allOdl, matchOdlItem]
  );
  const odlFacetCommittenti = useMemo(
    () =>
      Array.from(
        new Set(
          allOdl
            .filter((o) => matchOdlItem(o, 'committente'))
            .map((o) => o.ragioneSociale)
            .filter(Boolean)
        )
      ).sort(),
    [allOdl, matchOdlItem]
  );
  const odlFacetSettori = useMemo(
    () =>
      Array.from(
        new Set(
          allOdl
            .filter((o) => matchOdlItem(o, 'settore'))
            .map((o) => o.settoreBusiness)
            .filter(Boolean)
        )
      ).sort(),
    [allOdl, matchOdlItem]
  );
  const odlFacetStatiPortale = useMemo(() => {
    const present = new Set(
      allOdl
        .filter((o) => matchOdlItem(o, 'statoPortale'))
        .map((o) => o.statoPortale || 'in_corso')
    );
    return COMMESSA_STATI_PORTALE.filter((s) => present.has(s));
  }, [allOdl, matchOdlItem]);

  // =========================================================================
  // CHIP FILTRI ATTIVI (COMMESSE)
  // =========================================================================
  const activeFilterChips = useMemo(() => {
    const formatMultiChip = (
      prefix: string,
      rawVal: string,
      mapLabel?: (v: string) => string
    ): string => {
      const vals = rawVal
        .split('||')
        .filter(Boolean)
        .map((v) => (mapLabel ? mapLabel(v) : v));
      if (vals.length <= 1) return `${prefix}: ${vals[0] || ''}`;
      if (vals.length === 2) return `${prefix}: ${vals[0]}, ${vals[1]}`;
      return `${prefix}: ${vals[0]} +${vals.length - 1}`;
    };

    const chips: Array<{ key: string; label: string; clear: () => void }> = [];
    if (statoErpFilter !== 'ALL') {
      chips.push({
        key: 'statoErp',
        label: formatMultiChip('Stato ERP', statoErpFilter),
        clear: () => {
          setStatoErpFilter('ALL');
          setPage(1);
        },
      });
    }
    if (commessaCodeQ) {
      chips.push({
        key: 'commessaCodeQ',
        label: `Nr. contiene: "${commessaCodeQ}"`,
        clear: () => {
          setCommessaCodeQ('');
          setPage(1);
        },
      });
    }
    if (odlFilter !== 'ALL') {
      chips.push({
        key: 'odl',
        label: formatMultiChip('ODL', odlFilter),
        clear: () => {
          setOdlFilter('ALL');
          setPage(1);
        },
      });
    }
    if (odlTipoFilter !== 'ALL') {
      chips.push({
        key: 'odlTipo',
        label: formatMultiChip('Tipo ODL', odlTipoFilter),
        clear: () => {
          setOdlTipoFilter('ALL');
          setPage(1);
        },
      });
    }
    if (descrizioneQ) {
      chips.push({
        key: 'descrizioneQ',
        label: `Descrizione: "${descrizioneQ}"`,
        clear: () => {
          setDescrizioneQ('');
          setPage(1);
        },
      });
    }
    if (garaFilter !== 'ALL') {
      chips.push({
        key: 'gara',
        label: formatMultiChip('Gara', garaFilter),
        clear: () => {
          setGaraFilter('ALL');
          setPage(1);
        },
      });
    }
    if (committenteFilter !== 'ALL') {
      chips.push({
        key: 'committente',
        label: formatMultiChip('Committente', committenteFilter),
        clear: () => {
          setCommittenteFilter('ALL');
          setPage(1);
        },
      });
    }
    if (settoreFilter !== 'ALL') {
      chips.push({
        key: 'settore',
        label: formatMultiChip('Settore', settoreFilter),
        clear: () => {
          setSettoreFilter('ALL');
          setPage(1);
        },
      });
    }
    if (assistenteFilter !== 'ALL') {
      chips.push({
        key: 'assistente',
        label: formatMultiChip('Assistente', assistenteFilter),
        clear: () => {
          setAssistenteFilter('ALL');
          setPage(1);
        },
      });
    }
    if (statoPortaleFilter !== 'ALL') {
      chips.push({
        key: 'statoPortale',
        label: formatMultiChip(
          'Stato Portale',
          statoPortaleFilter,
          (v) =>
            COMMESSA_STATO_PORTALE_LABELS[v as CommessaStatoPortale] || v
        ),
        clear: () => {
          setStatoPortaleFilter('ALL');
          setPage(1);
        },
      });
    }
    if (onlyWithActivity) {
      chips.push({
        key: 'onlyWithActivity',
        label: 'Solo con uscite',
        clear: () => {
          setOnlyWithActivity(false);
          setPage(1);
        },
      });
    }
    return chips;
  }, [
    statoErpFilter,
    commessaCodeQ,
    odlFilter,
    odlTipoFilter,
    descrizioneQ,
    garaFilter,
    committenteFilter,
    settoreFilter,
    assistenteFilter,
    statoPortaleFilter,
    onlyWithActivity,
  ]);

  const resetCommesseFilters = () => {
    setSearchInput('');
    setCommessaCodeQ('');
    setDescrizioneQ('');
    setStatoErpFilter('Rilasciata');
    setCommittenteFilter('ALL');
    setGaraFilter('ALL');
    setOdlFilter('ALL');
    setAssistenteFilter('ALL');
    setOdlTipoFilter('ALL');
    setSettoreFilter('ALL');
    setStatoPortaleFilter('ALL');
    setOnlyWithActivity(false);
    setPage(1);
  };

  const resetOdlFilters = () => {
    setOdlSearch('');
    setOdlColCodeQ('');
    setOdlColDescQ('');
    setOdlTabTipo('ALL');
    setOdlTabGara('ALL');
    setOdlTabCommittente('ALL');
    setOdlTabSettore('ALL');
    setOdlTabStatoPortale('ALL');
    setOdlTabOnlyActivity(false);
  };

  // =========================================================================
  // SELEZIONE MULTIPLA & AZIONI CUMULATIVE (COLORE + CHIUSURA / STATO)
  // =========================================================================
  const toggleSelectCommessa = (code: string) => {
    setSelectedCommessaCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const allPagedCommesseSelected =
    pagedCommesse.length > 0 &&
    pagedCommesse.every((c) => selectedCommessaCodes.has(c.commessaCode));

  const toggleSelectPageCommesse = () => {
    setSelectedCommessaCodes((prev) => {
      const next = new Set(prev);
      if (allPagedCommesseSelected) {
        for (const c of pagedCommesse) next.delete(c.commessaCode);
      } else {
        for (const c of pagedCommesse) next.add(c.commessaCode);
      }
      return next;
    });
  };

  const toggleSelectOdl = (code: string) => {
    setSelectedOdlCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const allFilteredOdlSelected =
    filteredOdlItems.length > 0 &&
    filteredOdlItems.every((o) => selectedOdlCodes.has(o.odlCode));

  const toggleSelectAllFilteredOdl = () => {
    setSelectedOdlCodes((prev) => {
      const next = new Set(prev);
      if (allFilteredOdlSelected) {
        for (const o of filteredOdlItems) next.delete(o.odlCode);
      } else {
        for (const o of filteredOdlItems) next.add(o.odlCode);
      }
      return next;
    });
  };

  const handleBulkAction = async (opts: {
    statoPortale?: CommessaStatoPortale;
    colorId?: TaskColorId;
  }) => {
    if (activeTab === 'commesse') {
      const codes = Array.from(selectedCommessaCodes);
      if (codes.length === 0) return;
      if (
        opts.statoPortale === 'chiusa' &&
        codes.length > 1 &&
        !window.confirm(
          `Chiudere cumulativamente ${codes.length} commesse selezionate sul portale?`
        )
      ) {
        return;
      }
      setExecutingBulk(true);
      try {
        await bulkUpdateCommesseAdmin({
          commessaCodes: codes,
          statoPortale: opts.statoPortale,
          colorId: opts.colorId,
        });
        invalidateCommesseCatalogCache();
        await loadCatalog(true);
        setSelectedCommessaCodes(new Set());
        setBulkColorPickerOpen(false);
        showToast(
          opts.colorId
            ? `Colore aggiornato su ${codes.length} commesse.`
            : `Stato "${
                COMMESSA_STATO_PORTALE_LABELS[opts.statoPortale!]
              }" applicato a ${codes.length} commesse.`,
          'success'
        );
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Errore aggiornamento cumulativo commesse.',
          'error'
        );
      } finally {
        setExecutingBulk(false);
      }
    } else {
      const codes = Array.from(selectedOdlCodes);
      if (codes.length === 0) return;
      if (
        opts.statoPortale === 'chiusa' &&
        !window.confirm(
          propagateOdlToCommesse
            ? `Chiudere ${codes.length} Ordini di Lavoro selezionati e TUTTE le relative commesse sul portale?`
            : `Chiudere ${codes.length} Ordini di Lavoro selezionati sul portale?`
        )
      ) {
        return;
      }
      setExecutingBulk(true);
      try {
        await bulkUpdateOdlAdmin({
          odlCodes: codes,
          statoPortale: opts.statoPortale,
          colorId: opts.colorId,
          propagateToCommesse: propagateOdlToCommesse,
        });
        invalidateCommesseCatalogCache();
        await loadCatalog(true);
        setSelectedOdlCodes(new Set());
        setBulkColorPickerOpen(false);
        showToast(
          opts.colorId
            ? propagateOdlToCommesse
              ? `Colore applicato a ${codes.length} ODL e propagato a tutte le loro commesse.`
              : `Colore applicato a ${codes.length} ODL.`
            : propagateOdlToCommesse
              ? `Stato "${
                  COMMESSA_STATO_PORTALE_LABELS[opts.statoPortale!]
                }" applicato a ${codes.length} ODL e alle relative commesse.`
              : `Stato "${
                  COMMESSA_STATO_PORTALE_LABELS[opts.statoPortale!]
                }" applicato a ${codes.length} ODL.`,
          'success'
        );
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Errore aggiornamento cumulativo ODL.',
          'error'
        );
      } finally {
        setExecutingBulk(false);
      }
    }
  };

  // =========================================================================
  // FASCICOLO COMMESSA
  // =========================================================================
  const openCommessaDetail = useCallback(
    async (code: string) => {
      setDetailCode(code);
      setLoadingDetail(true);
      setWoFormOpen(false);
      setEditingWo(null);
      try {
        const payload = await fetchCommessaDetail(code);
        setDetailData(payload);
        setEditStatoPortale(payload.commessa.statoPortale);
        setEditColorId(payload.commessa.colorId || 'peacock');
        setEditNoteAdmin(payload.commessa.noteAdmin || '');
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Errore apertura fascicolo commessa.',
          'error'
        );
        setDetailCode(null);
      } finally {
        setLoadingDetail(false);
      }
    },
    [showToast]
  );

  // =========================================================================
  // IMPORT XLSX DELTA
  // =========================================================================
  const openImportModal = async (mode: 'commesse' | 'odl') => {
    setImportMode(mode);
    setSelectedFileName('');
    setParsedCommesseRows([]);
    setParsedOdlRows([]);
    setImportProgress(null);
    setIncludeNewTerminated(false);
    try {
      const hashes =
        mode === 'commesse'
          ? await fetchCommesseHashes()
          : await fetchOdlHashes();
      setExistingHashesCache(hashes);
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Errore lettura stato attuale dal DB.',
        'error'
      );
      setExistingHashesCache({});
    }
  };

  const handleSelectXlsxFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !importMode) return;

    setParsingFile(true);
    setSelectedFileName(file.name);
    try {
      if (importMode === 'commesse') {
        const res = await parseCommesseXlsxFile(file);
        setParsedCommesseRows(res.validRows);
      } else {
        const res = await parseOdlXlsxFile(file);
        setParsedOdlRows(res.validRows);
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Errore lettura file Excel.',
        'error'
      );
      setParsedCommesseRows([]);
      setParsedOdlRows([]);
    } finally {
      setParsingFile(false);
    }
  };

  const commesseDeltaPreview = useMemo(() => {
    if (importMode !== 'commesse' || parsedCommesseRows.length === 0) {
      return null;
    }
    return computeCommesseImportDelta({
      parsedRows: parsedCommesseRows,
      existingHashes: existingHashesCache,
      includeNewTerminated,
    });
  }, [importMode, parsedCommesseRows, existingHashesCache, includeNewTerminated]);

  const odlDeltaPreview = useMemo(() => {
    if (importMode !== 'odl' || parsedOdlRows.length === 0) {
      return null;
    }
    return computeOdlImportDelta({
      parsedRows: parsedOdlRows,
      existingHashes: existingHashesCache,
    });
  }, [importMode, parsedOdlRows, existingHashesCache]);

  const handleExecuteDeltaImport = async () => {
    if (!importMode) return;
    setImportingToD1(true);
    try {
      if (importMode === 'commesse' && commesseDeltaPreview) {
        const rows = commesseDeltaPreview.toUpsert;
        setImportProgress({ done: 0, total: rows.length });
        let written = 0;
        for (let i = 0; i < rows.length; i += IMPORT_CHUNK_SIZE) {
          const chunk = rows.slice(i, i + IMPORT_CHUNK_SIZE);
          written += await importCommesseDeltaBatch(chunk);
          setImportProgress({
            done: Math.min(i + chunk.length, rows.length),
            total: rows.length,
          });
        }
        showToast(
          `Import Commesse completato: ${written} righe salvate su D1 (${commesseDeltaPreview.unchangedCount} invariate saltate).`,
          'success'
        );
      } else if (importMode === 'odl' && odlDeltaPreview) {
        const rows = odlDeltaPreview.toUpsert;
        setImportProgress({ done: 0, total: rows.length });
        let written = 0;
        for (let i = 0; i < rows.length; i += IMPORT_CHUNK_SIZE) {
          const chunk = rows.slice(i, i + IMPORT_CHUNK_SIZE);
          written += await importOdlDeltaBatch(chunk);
          setImportProgress({
            done: Math.min(i + chunk.length, rows.length),
            total: rows.length,
          });
        }
        showToast(
          `Import ODL completato: ${written} Ordini di Lavoro salvati su D1.`,
          'success'
        );
      }

      setImportMode(null);
      invalidateCommesseCatalogCache();
      await loadCatalog(true);
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Errore durante l’importazione su D1.',
        'error'
      );
    } finally {
      setImportingToD1(false);
      setImportProgress(null);
    }
  };

  // --- Salvataggio campi Admin & Lavorazioni nel Fascicolo ---
  const handleSaveCommessaAdminFields = async () => {
    if (!detailData) return;
    setSavingAdminFields(true);
    try {
      await updateCommessaAdminFields({
        commessaCode: detailData.commessa.commessaCode,
        statoPortale: editStatoPortale,
        colorId: editColorId,
        noteAdmin: editNoteAdmin,
      });
      showToast('Impostazioni commessa salvate.', 'success');
      invalidateCommesseCatalogCache();
      await openCommessaDetail(detailData.commessa.commessaCode);
      void loadCatalog(true);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Errore salvataggio commessa.',
        'error'
      );
    } finally {
      setSavingAdminFields(false);
    }
  };

  const openNewWoForm = () => {
    setEditingWo(null);
    setWoTitolo('');
    setWoTk('');
    setWoSito('');
    setWoStato('da_pianificare');
    setWoNote('');
    setWoFormOpen(true);
  };

  const openEditWoForm = (wo: WorkOrder) => {
    setEditingWo(wo);
    setWoTitolo(wo.titolo);
    setWoTk(wo.riferimentoTk || '');
    setWoSito(wo.sitoSpecifico || '');
    setWoStato(wo.statoAdmin);
    setWoNote(wo.noteAdmin || '');
    setWoFormOpen(true);
  };

  const handleSaveWorkOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailData) return;
    setSavingWo(true);
    try {
      await upsertWorkOrder({
        workOrderId: editingWo?.workOrderId,
        commessaCode: detailData.commessa.commessaCode,
        titolo: woTitolo,
        riferimentoTk: woTk,
        sitoSpecifico: woSito,
        statoAdmin: woStato,
        noteAdmin: woNote,
      });
      showToast(
        editingWo ? 'Lavorazione aggiornata.' : 'Lavorazione creata.',
        'success'
      );
      setWoFormOpen(false);
      setEditingWo(null);
      invalidateCommesseCatalogCache();
      await openCommessaDetail(detailData.commessa.commessaCode);
      void loadCatalog(true);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Errore salvataggio lavorazione.',
        'error'
      );
    } finally {
      setSavingWo(false);
    }
  };

  const handleDeleteWorkOrder = async (wo: WorkOrder) => {
    if (!detailData) return;
    if (
      !window.confirm(
        `Eliminare la lavorazione "${wo.titolo}"? Le uscite in calendario resteranno intatte.`
      )
    ) {
      return;
    }
    try {
      await deleteWorkOrder(wo.workOrderId);
      showToast('Lavorazione rimossa.', 'info');
      invalidateCommesseCatalogCache();
      await openCommessaDetail(detailData.commessa.commessaCode);
      void loadCatalog(true);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Errore eliminazione lavorazione.',
        'error'
      );
    }
  };

  const activeSelectionCount =
    activeTab === 'commesse'
      ? selectedCommessaCodes.size
      : selectedOdlCodes.size;

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="inline-flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('commesse');
              setBulkColorPickerOpen(false);
            }}
            className={`inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
              activeTab === 'commesse'
                ? 'bg-slate-900 text-white border-slate-950'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <Briefcase className="w-4 h-4" />
            <span>Commesse ({filteredCommesse.length})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('odl');
              setBulkColorPickerOpen(false);
            }}
            className={`inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border text-xs font-semibold cursor-pointer transition-colors ${
              activeTab === 'odl'
                ? 'bg-slate-900 text-white border-slate-950'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <FolderKanban className="w-4 h-4" />
            <span>Ordini di Lavoro ({filteredOdlItems.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void openImportModal('odl')}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 hover:border-slate-400 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            <span>Importa ODL (.xlsx)</span>
          </button>

          <button
            type="button"
            onClick={() => void openImportModal('commesse')}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border border-slate-950 bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Importa Commesse (.xlsx)</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          BARRA AZIONI CUMULATIVE (COMPARE QUANDO CI SONO RIGHE SELEZIONATE)
         ===================================================================== */}
      {activeSelectionCount > 0 && (
        <div className="bg-slate-900 text-white rounded-xl p-3.5 space-y-3 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span className="font-mono font-bold bg-white/15 px-2.5 py-1 rounded-md tabular-nums">
                {activeSelectionCount}{' '}
                {activeTab === 'commesse'
                  ? activeSelectionCount === 1
                    ? 'commessa selezionata'
                    : 'commesse selezionate'
                  : activeSelectionCount === 1
                    ? 'ODL selezionato'
                    : 'ODL selezionati'}
              </span>

              {activeTab === 'commesse' &&
                selectedCommessaCodes.size < filteredCommesse.length && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedCommessaCodes(
                        new Set(filteredCommesse.map((c) => c.commessaCode))
                      )
                    }
                    className="underline text-slate-200 hover:text-white cursor-pointer"
                  >
                    Seleziona tutte le {filteredCommesse.length} filtrate
                  </button>
                )}

              <button
                type="button"
                onClick={() => {
                  if (activeTab === 'commesse') {
                    setSelectedCommessaCodes(new Set());
                  } else {
                    setSelectedOdlCodes(new Set());
                  }
                  setBulkColorPickerOpen(false);
                }}
                className="underline text-slate-300 hover:text-white cursor-pointer"
              >
                Deseleziona
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeTab === 'odl' && (
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 text-[11px] font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={propagateOdlToCommesse}
                    onChange={(e) =>
                      setPropagateOdlToCommesse(e.target.checked)
                    }
                    className="w-3.5 h-3.5 rounded border-white/40"
                  />
                  <span>Applica anche a tutte le commesse dell&apos;OL</span>
                </label>
              )}

              <button
                type="button"
                disabled={executingBulk}
                onClick={() => setBulkColorPickerOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-white text-slate-900 text-xs font-semibold hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                <Palette className="w-3.5 h-3.5" />
                <span>Associa colore</span>
              </button>

              <select
                disabled={executingBulk}
                defaultValue=""
                onChange={(e) => {
                  const nextState = e.target.value as CommessaStatoPortale | '';
                  e.target.value = '';
                  if (nextState) {
                    void handleBulkAction({ statoPortale: nextState });
                  }
                }}
                className="min-h-[34px] px-3 rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <option value="" disabled>
                  Cambia stato...
                </option>
                {COMMESSA_STATI_PORTALE.map((s) => (
                  <option key={s} value={s}>
                    Imposta: {COMMESSA_STATO_PORTALE_LABELS[s]}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={executingBulk}
                onClick={() => void handleBulkAction({ statoPortale: 'chiusa' })}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {executingBulk
                    ? 'Applicazione...'
                    : activeTab === 'odl'
                      ? 'Chiudi ODL'
                      : 'Chiudi selezionate'}
                </span>
              </button>
            </div>
          </div>

          {bulkColorPickerOpen && (
            <div className="bg-white text-slate-900 rounded-lg p-3 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div className="flex-1 min-w-0">
                <TaskColorPicker
                  compact
                  value={bulkDraftColor}
                  onChange={setBulkDraftColor}
                  operatorColorLabels={settings.operatorColorLabels}
                />
                {activeTab === 'odl' && (
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    Anche le nuove commesse che importerai in futuro da Excel su questi ODL erediteranno automaticamente questo colore.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={executingBulk}
                  onClick={() => setBulkColorPickerOpen(false)}
                  className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={executingBulk}
                  onClick={() => void handleBulkAction({ colorId: bulkDraftColor })}
                  className="min-h-[34px] px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                >
                  {executingBulk ? 'Salvataggio...' : 'Applica colore'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 1: COMMESSE — RICERCA GLOBALE + FILTRI EXCEL A CASCATA (0 QUERY D1)
         ===================================================================== */}
      {activeTab === 'commesse' && (
        <>
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[260px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Ricerca globale istantanea (Nr., descrizione, ODL, gara, committente, assistente, note)..."
                  className="w-full min-h-[38px] pl-9 pr-8 py-1.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    title="Svuota ricerca globale"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <label className="inline-flex items-center gap-2 min-h-[38px] px-3 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyWithActivity}
                  onChange={(e) => {
                    setOnlyWithActivity(e.target.checked);
                    setPage(1);
                  }}
                  className="w-4 h-4 rounded border-slate-300 text-slate-900"
                />
                <span>Solo con uscite in calendario</span>
              </label>

              <button
                type="button"
                onClick={resetCommesseFilters}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                title="Ripristina filtri predefiniti (Stato ERP: Rilasciata)"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset filtri</span>
              </button>

              <button
                type="button"
                onClick={() => void loadCatalog(true)}
                disabled={loadingCatalog}
                className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                title="Ricarica catalogo da Cloudflare D1"
              >
                <RefreshCw
                  className={`w-4 h-4 ${loadingCatalog ? 'animate-spin' : ''}`}
                />
              </button>
            </div>

            {activeFilterChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-slate-500 mr-1">
                  Filtri attivi:
                </span>
                {activeFilterChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={chip.clear}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-700 cursor-pointer"
                    title="Clicca per rimuovere questo filtro"
                  >
                    <span>{chip.label}</span>
                    <X className="w-3 h-3 opacity-80" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="py-2 pl-3 pr-1 w-9">
                      <input
                        type="checkbox"
                        checked={allPagedCommesseSelected}
                        onChange={toggleSelectPageCommesse}
                        className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                        title="Seleziona tutte le commesse di questa pagina"
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Nr. Commessa"
                        textValue={commessaCodeQ}
                        textPlaceholder="Codice commessa..."
                        onTextChange={(v) => {
                          setCommessaCodeQ(v);
                          setPage(1);
                        }}
                        secondaryLabel="Stato ERP"
                        secondaryValue={statoErpFilter}
                        secondaryAllLabel="Tutti"
                        secondaryOptions={commFacetStatiErp.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSecondaryChange={(v) => {
                          setStatoErpFilter(v);
                          setPage(1);
                        }}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Ordine di Lavoro"
                        selectedValue={odlFilter}
                        allLabel={`Tutti gli ODL (${commFacetOdlCodes.length})`}
                        options={commFacetOdlCodes.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={(v) => {
                          setOdlFilter(v);
                          setPage(1);
                        }}
                        secondaryLabel="Tipo ODL"
                        secondaryValue={odlTipoFilter}
                        secondaryAllLabel="Tutti"
                        secondaryOptions={commFacetOdlTipi.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSecondaryChange={(v) => {
                          setOdlTipoFilter(v);
                          setPage(1);
                        }}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Descrizione"
                        textValue={descrizioneQ}
                        textPlaceholder="Descrizione contiene..."
                        onTextChange={(v) => {
                          setDescrizioneQ(v);
                          setPage(1);
                        }}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Gara / Appalto"
                        selectedValue={garaFilter}
                        allLabel={`Tutte (${commFacetGare.length})`}
                        options={commFacetGare.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={(v) => {
                          setGaraFilter(v);
                          setPage(1);
                        }}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Committente"
                        selectedValue={committenteFilter}
                        allLabel={`Tutti (${commFacetCommittenti.length})`}
                        options={commFacetCommittenti.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={(v) => {
                          setCommittenteFilter(v);
                          setPage(1);
                        }}
                        secondaryLabel="Settore"
                        secondaryValue={settoreFilter}
                        secondaryAllLabel="Tutti"
                        secondaryOptions={commFacetSettori.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSecondaryChange={(v) => {
                          setSettoreFilter(v);
                          setPage(1);
                        }}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Assistente"
                        selectedValue={assistenteFilter}
                        allLabel={`Tutti (${commFacetAssistenti.length})`}
                        options={commFacetAssistenti.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={(v) => {
                          setAssistenteFilter(v);
                          setPage(1);
                        }}
                      />
                    </th>
                    <th className="py-2 px-3 text-right">Uscite</th>
                    <th className="py-2 px-3 text-right">Persone</th>
                    <th className="py-2 px-3 text-right">Ore-Uomo</th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Stato Portale"
                        selectedValue={statoPortaleFilter}
                        allLabel="Tutti gli stati"
                        options={commFacetStatiPortale.map((s) => ({
                          value: s,
                          label: COMMESSA_STATO_PORTALE_LABELS[s] || s,
                        }))}
                        onSelectValue={(v) => {
                          setStatoPortaleFilter(v);
                          setPage(1);
                        }}
                      />
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {loadingCatalog && allCommesse.length === 0 ? (
                    <tr>
                      <td
                        colSpan={11}
                        className="p-12 text-center text-xs text-slate-500"
                      >
                        Caricamento catalogo commesse da Cloudflare D1...
                      </td>
                    </tr>
                  ) : pagedCommesse.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="p-12 text-center space-y-2">
                        <p className="text-sm font-semibold text-slate-900">
                          Nessuna commessa trovata con i filtri attuali
                        </p>
                        <p className="text-xs text-slate-500">
                          Clicca sulle intestazioni di colonna o su &quot;Reset filtri&quot; per modificare i criteri.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    pagedCommesse.map((c) => {
                      const isChecked = selectedCommessaCodes.has(
                        c.commessaCode
                      );
                      const swatchClass =
                        COLOR_SWATCH_CLASSES[c.colorId || 'peacock'] ||
                        'bg-sky-500';
                      const opLabel =
                        settings.operatorColorLabels?.[c.colorId || 'peacock'] ||
                        '';

                      return (
                        <tr
                          key={c.commessaCode}
                          onClick={() => void openCommessaDetail(c.commessaCode)}
                          className={`cursor-pointer transition-colors ${
                            isChecked ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td
                            className="py-2.5 pl-3 pr-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() =>
                                toggleSelectCommessa(c.commessaCode)
                              }
                              className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${swatchClass}`}
                                title={opLabel || c.colorId}
                              />
                              <span>{c.commessaCode}</span>
                            </div>
                            <div className="text-[10px] font-sans font-normal text-slate-500 pl-4">
                              {c.statoErp}
                              {opLabel ? ` · ${opLabel}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                            <div>{c.odlCode || '—'}</div>
                            {c.odlTipo && (
                              <div className="text-[10px] font-sans text-slate-500">
                                {c.odlTipo}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-900 max-w-xs">
                            <div className="truncate font-medium">
                              {c.descrizione || '—'}
                            </div>
                            {c.lavorazioniTotali > 0 && (
                              <div className="text-[10px] text-slate-500">
                                {c.lavorazioniAperte} lav. aperte /{' '}
                                {c.lavorazioniTotali} totali
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                            {c.garaAppalto || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 max-w-[190px]">
                            <div className="truncate">
                              {c.ragioneSociale || '—'}
                            </div>
                            {c.odlSettoreBusiness && (
                              <div className="text-[10px] text-slate-400 truncate">
                                {c.odlSettoreBusiness}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                            {c.assistenteNome || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                c.usciteTotali > 0
                                  ? 'font-semibold text-slate-900'
                                  : 'text-slate-400'
                              }
                            >
                              {c.usciteTotali}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                c.personeUniche > 0
                                  ? 'font-semibold text-slate-900'
                                  : 'text-slate-400'
                              }
                            >
                              {c.personeUniche}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                c.oreUomoTotali > 0
                                  ? 'font-semibold text-slate-900'
                                  : 'text-slate-400'
                              }
                            >
                              {formatHours(c.oreUomoTotali)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${getStatoPortaleBadgeClass(
                                c.statoPortale
                              )}`}
                            >
                              {COMMESSA_STATO_PORTALE_LABELS[c.statoPortale]}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {filteredCommesse.length > 0 && (
              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-4 text-xs">
                <span className="font-mono text-slate-600 tabular-nums">
                  Pagina {page} di {totalPages} · {filteredCommesse.length}{' '}
                  commesse filtrate (su {allCommesse.length} in cache · 0 query D1)
                </span>
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 min-h-[32px] px-3 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Precedente</span>
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 min-h-[32px] px-3 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <span>Successiva</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* =====================================================================
          TAB 2: ORDINI DI LAVORO (ODL — SELEZIONE MULTIPLA + COLORE + CHIUSURA)
         ===================================================================== */}
      {activeTab === 'odl' && (
        <>
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={odlSearch}
                onChange={(e) => setOdlSearch(e.target.value)}
                placeholder="Ricerca globale Ordini di Lavoro (ODL, descrizione, gara, committente, settore)..."
                className="w-full min-h-[38px] pl-9 pr-8 py-1.5 rounded-lg border border-slate-300 text-xs text-slate-900"
              />
              {odlSearch && (
                <button
                  type="button"
                  onClick={() => setOdlSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <label className="inline-flex items-center gap-2 min-h-[38px] px-3 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={odlTabOnlyActivity}
                onChange={(e) => setOdlTabOnlyActivity(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-slate-900"
              />
              <span>Solo con attività</span>
            </label>

            <button
              type="button"
              onClick={resetOdlFilters}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset filtri</span>
            </button>

            <button
              type="button"
              onClick={() => void loadCatalog(true)}
              disabled={loadingCatalog}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              title="Ricarica ODL da Cloudflare D1"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingCatalog ? 'animate-spin' : ''}`}
              />
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="py-2 pl-3 pr-1 w-9">
                      <input
                        type="checkbox"
                        checked={allFilteredOdlSelected}
                        onChange={toggleSelectAllFilteredOdl}
                        className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                        title="Seleziona tutti gli ODL filtrati"
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="ODL Nr."
                        textValue={odlColCodeQ}
                        textPlaceholder="Codice ODL..."
                        onTextChange={setOdlColCodeQ}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Tipo"
                        selectedValue={odlTabTipo}
                        allLabel={`Tutti (${odlFacetTipi.length})`}
                        options={odlFacetTipi.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={setOdlTabTipo}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Descrizione"
                        textValue={odlColDescQ}
                        textPlaceholder="Descrizione contiene..."
                        onTextChange={setOdlColDescQ}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Gara / Appalto"
                        selectedValue={odlTabGara}
                        allLabel={`Tutte (${odlFacetGare.length})`}
                        options={odlFacetGare.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={setOdlTabGara}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Committente"
                        selectedValue={odlTabCommittente}
                        allLabel={`Tutti (${odlFacetCommittenti.length})`}
                        options={odlFacetCommittenti.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={setOdlTabCommittente}
                      />
                    </th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Settore / Tecnica"
                        selectedValue={odlTabSettore}
                        allLabel={`Tutti (${odlFacetSettori.length})`}
                        options={odlFacetSettori.map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onSelectValue={setOdlTabSettore}
                      />
                    </th>
                    <th className="py-2 px-3 text-right">Commesse Ril.</th>
                    <th className="py-2 px-3 text-right">Uscite</th>
                    <th className="py-2 px-3 text-right">Ore-Uomo</th>
                    <th className="py-2 px-3">
                      <ExcelColumnFilter
                        label="Stato Portale"
                        selectedValue={odlTabStatoPortale}
                        allLabel="Tutti gli stati"
                        options={odlFacetStatiPortale.map((s) => ({
                          value: s,
                          label: COMMESSA_STATO_PORTALE_LABELS[s] || s,
                        }))}
                        onSelectValue={setOdlTabStatoPortale}
                      />
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {loadingCatalog && allOdl.length === 0 ? (
                    <tr>
                      <td
                        colSpan={11}
                        className="p-12 text-center text-xs text-slate-500"
                      >
                        Caricamento Ordini di Lavoro...
                      </td>
                    </tr>
                  ) : filteredOdlItems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={11}
                        className="p-12 text-center text-xs text-slate-500"
                      >
                        Nessun Ordine di Lavoro trovato con i filtri attuali.
                      </td>
                    </tr>
                  ) : (
                    filteredOdlItems.map((o) => {
                      const isChecked = selectedOdlCodes.has(o.odlCode);
                      const colorId = o.colorId || 'peacock';
                      const swatchClass =
                        COLOR_SWATCH_CLASSES[colorId] || 'bg-sky-500';
                      const opLabel =
                        settings.operatorColorLabels?.[colorId] || '';
                      const odlStato: CommessaStatoPortale =
                        o.statoPortale || 'in_corso';

                      return (
                        <tr
                          key={o.odlCode}
                          onClick={() => {
                            setOdlFilter(o.odlCode);
                            setStatoErpFilter('Rilasciata');
                            setPage(1);
                            setActiveTab('commesse');
                          }}
                          className={`cursor-pointer transition-colors ${
                            isChecked ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                          }`}
                          title="Clicca per aprire le commesse di questo Ordine di Lavoro (usa la checkbox a sinistra per colore o chiusura massiva)"
                        >
                          <td
                            className="py-2.5 pl-3 pr-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelectOdl(o.odlCode)}
                              className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${swatchClass}`}
                                title={opLabel || colorId}
                              />
                              <span>{o.odlCode}</span>
                            </div>
                            {opLabel && (
                              <div className="text-[10px] font-sans font-normal text-slate-500 pl-4">
                                {opLabel}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-700">
                              {o.tipo || '—'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-900 max-w-xs truncate font-medium">
                            {o.descrizione}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                            {o.garaAppalto || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 max-w-[180px] truncate">
                            {o.ragioneSociale || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                            <div>{o.settoreBusiness || '—'}</div>
                            {o.tipologiaTecnica && (
                              <div className="text-[10px] text-slate-400">
                                {o.tipologiaTecnica}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <span className="font-semibold text-slate-900">
                              {o.commesseRilasciate}
                            </span>
                            <span className="text-slate-400">
                              /{o.commesseTotali}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {o.usciteTotali}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                            {formatHours(o.oreUomoTotali)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${getStatoPortaleBadgeClass(
                                odlStato
                              )}`}
                            >
                              {COMMESSA_STATO_PORTALE_LABELS[odlStato]}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* =====================================================================
          MODALE IMPORT XLSX (ODL o COMMESSE) — LETTURA LOCALE + DELTA D1
         ===================================================================== */}
      {importMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {importMode === 'commesse'
                    ? 'Importa Lista Commesse (.xlsx)'
                    : 'Importa Lista Ordini di Lavoro (.xlsx)'}
                </h3>
                <p className="text-xs text-slate-500">
                  Il file viene letto sul tuo PC e su D1 vengono scritte solo le righe nuove o modificate.
                </p>
              </div>
              <button
                type="button"
                disabled={importingToD1}
                onClick={() => setImportMode(null)}
                className="w-8 h-8 rounded-lg border border-slate-300 bg-white flex items-center justify-center text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                type="file"
                accept=".xlsx"
                disabled={parsingFile || importingToD1}
                onChange={handleSelectXlsxFile}
                className="block w-full text-xs text-slate-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-semibold file:bg-white file:text-slate-800 hover:file:bg-slate-50 cursor-pointer"
              />

              {parsingFile && (
                <p className="text-xs text-slate-600 font-medium">
                  Lettura file {selectedFileName} in corso...
                </p>
              )}

              {importMode === 'commesse' &&
                parsedCommesseRows.length > 0 &&
                commesseDeltaPreview && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
                    <div className="font-semibold text-slate-900">
                      Anteprima analisi (
                      {parsedCommesseRows.length.toLocaleString('it-IT')} righe
                      uniche lette)
                    </div>

                    <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Nuove da inserire
                        </div>
                        <div className="text-base font-semibold text-emerald-700">
                          +{commesseDeltaPreview.newCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Modificate da aggiornare
                        </div>
                        <div className="text-base font-semibold text-sky-700">
                          {commesseDeltaPreview.updatedCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Già allineate (saltate)
                        </div>
                        <div className="text-base font-semibold text-slate-600">
                          {commesseDeltaPreview.unchangedCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Terminate escluse
                        </div>
                        <div className="text-base font-semibold text-slate-500">
                          {commesseDeltaPreview.skippedTerminatedCount}
                        </div>
                      </div>
                    </div>

                    <label className="flex items-center gap-2 pt-1 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeNewTerminated}
                        onChange={(e) =>
                          setIncludeNewTerminated(e.target.checked)
                        }
                        className="w-4 h-4 rounded border-slate-300 text-slate-900"
                      />
                      <span>
                        Includi anche le nuove commesse già &quot;Terminata&quot; (sconsigliato: aumenta lo spazio usato su D1)
                      </span>
                    </label>

                    <p className="text-[11px] text-slate-500">
                      Le nuove commesse ereditano il colore dell&apos;ODL; le impostazioni Admin sulle esistenti non vengono mai sovrascritte.
                    </p>
                  </div>
                )}

              {importMode === 'odl' &&
                parsedOdlRows.length > 0 &&
                odlDeltaPreview && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                    <div className="font-semibold text-slate-900">
                      Anteprima ODL ({parsedOdlRows.length} Ordini di Lavoro
                      letti)
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Nuovi
                        </div>
                        <div className="text-base font-semibold text-emerald-700">
                          +{odlDeltaPreview.newCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Aggiornati
                        </div>
                        <div className="text-base font-semibold text-sky-700">
                          {odlDeltaPreview.updatedCount}
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <div className="font-sans text-[11px] text-slate-500">
                          Invariati
                        </div>
                        <div className="text-base font-semibold text-slate-600">
                          {odlDeltaPreview.unchangedCount}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

              {importProgress && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-mono text-slate-700">
                    <span>Salvataggio su Cloudflare D1...</span>
                    <span>
                      {importProgress.done} / {importProgress.total}
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-slate-900 transition-all"
                      style={{
                        width: `${
                          importProgress.total > 0
                            ? Math.round(
                                (importProgress.done / importProgress.total) *
                                  100
                              )
                            : 100
                        }%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={importingToD1}
                onClick={() => setImportMode(null)}
                className="min-h-[38px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={
                  importingToD1 ||
                  parsingFile ||
                  (importMode === 'commesse'
                    ? !commesseDeltaPreview ||
                      commesseDeltaPreview.toUpsert.length === 0
                    : !odlDeltaPreview || odlDeltaPreview.toUpsert.length === 0)
                }
                onClick={() => void handleExecuteDeltaImport()}
                className="min-h-[38px] px-4 rounded-lg border border-slate-950 bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-40"
              >
                {importingToD1
                  ? 'Importazione...'
                  : importMode === 'commesse'
                    ? `Salva ${commesseDeltaPreview?.toUpsert.length || 0} commesse`
                    : `Salva ${odlDeltaPreview?.toUpsert.length || 0} ODL`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          FASCICOLO DETTAGLIO COMMESSA (KPI AUTOMATICI + LAVORAZIONI ADMIN)
         ===================================================================== */}
      {detailCode && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-xs">
          <div className="w-full max-w-4xl h-full bg-white border-l border-slate-200 flex flex-col shadow-2xl overflow-hidden">
            <div className="shrink-0 px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-bold text-slate-900">
                    {detailCode}
                  </span>
                  {detailData?.commessa.odlCode && (
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                      ODL {detailData.commessa.odlCode}
                      {detailData.commessa.odlTipo
                        ? ` · ${detailData.commessa.odlTipo}`
                        : ''}
                    </span>
                  )}
                  {detailData?.commessa.statoErp && (
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-semibold">
                      ERP: {detailData.commessa.statoErp}
                    </span>
                  )}
                </div>
                <p className="text-sm font-semibold text-slate-800">
                  {detailData?.commessa.descrizione ||
                    'Caricamento fascicolo...'}
                </p>
                {detailData && (
                  <p className="text-xs text-slate-500">
                    {detailData.commessa.ragioneSociale || 'Committente n.d.'}
                    {detailData.commessa.garaAppalto
                      ? ` · Gara ${detailData.commessa.garaAppalto}`
                      : ''}
                    {detailData.commessa.assistenteNome
                      ? ` · Assistente: ${detailData.commessa.assistenteNome}`
                      : ''}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {detailData && onPlanTaskFromCommessa && (
                  <button
                    type="button"
                    onClick={() => {
                      onPlanTaskFromCommessa({
                        commessaCode: detailData.commessa.commessaCode,
                        descrizione: detailData.commessa.descrizione || '',
                        colorId: detailData.commessa.colorId,
                      });
                      setDetailCode(null);
                    }}
                    className="inline-flex items-center gap-2 min-h-[36px] px-3 rounded-lg bg-slate-900 border border-slate-950 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <CalendarPlus className="w-4 h-4" />
                    <span>Pianifica uscita</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDetailCode(null);
                    setDetailData(null);
                  }}
                  className="w-9 h-9 rounded-lg border border-slate-300 bg-white flex items-center justify-center text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-6">
              {loadingDetail || !detailData ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  Ricostruzione automatica uscite, ore-uomo e tecnici...
                </div>
              ) : (
                <>
                  {/* 4 KPI Automatici */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="border border-slate-200 rounded-xl p-3 bg-slate-50">
                      <div className="text-[11px] text-slate-500">
                        Uscite totali
                      </div>
                      <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                        {detailData.commessa.usciteTotali}{' '}
                        <span className="text-xs font-normal text-slate-500">
                          ({detailData.commessa.usciteCompletate} chiuse)
                        </span>
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-xl p-3 bg-slate-50">
                      <div className="text-[11px] text-slate-500 flex items-center gap-1">
                        <Users className="w-3.5 h-3.5" />
                        <span>Persone coinvolte</span>
                      </div>
                      <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                        {detailData.commessa.personeUniche}
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-xl p-3 bg-slate-50">
                      <div className="text-[11px] text-slate-500 flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        <span>Ore-Uomo totali</span>
                      </div>
                      <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                        {formatHours(detailData.commessa.oreUomoTotali)}
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-xl p-3 bg-slate-50">
                      <div className="text-[11px] text-slate-500">
                        Materiali / Foto
                      </div>
                      <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                        {detailData.usedMaterials.length} /{' '}
                        {detailData.photos.length}
                      </div>
                    </div>
                  </div>

                  {/* Regia Admin Commessa */}
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-slate-900">
                        Regia Interna Admin (non sovrascritta dagli import Excel)
                      </h4>
                      <button
                        type="button"
                        disabled={savingAdminFields}
                        onClick={() => void handleSaveCommessaAdminFields()}
                        className="inline-flex items-center gap-1.5 min-h-[32px] px-3 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>
                          {savingAdminFields ? 'Salvataggio...' : 'Salva'}
                        </span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-slate-700">
                          Stato Portale
                        </label>
                        <select
                          value={editStatoPortale}
                          onChange={(e) =>
                            setEditStatoPortale(
                              e.target.value as CommessaStatoPortale
                            )
                          }
                          className="w-full min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                        >
                          {COMMESSA_STATI_PORTALE.map((s) => (
                            <option key={s} value={s}>
                              {COMMESSA_STATO_PORTALE_LABELS[s]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <TaskColorPicker
                          compact
                          value={editColorId}
                          onChange={setEditColorId}
                          operatorColorLabels={settings.operatorColorLabels}
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        Note interne Admin
                      </label>
                      <textarea
                        rows={2}
                        value={editNoteAdmin}
                        onChange={(e) => setEditNoteAdmin(e.target.value)}
                        placeholder="Appunti interni di coordinamento, riferimenti sito o scadenze..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900"
                      />
                    </div>
                  </section>

                  {/* Ore per Tecnico + Spaccato Mensile */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <section className="border border-slate-200 rounded-xl p-4 space-y-2">
                      <h4 className="text-xs font-semibold text-slate-900">
                        Ore e uscite per tecnico (calcolo automatico)
                      </h4>
                      {detailData.techBreakdown.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Nessun tecnico ha ancora lavorato su questa commessa.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {detailData.techBreakdown.map((t) => (
                            <div
                              key={t.technicianKey}
                              className="py-2 flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-semibold text-slate-800 truncate">
                                {t.technicianName}
                              </span>
                              <span className="font-mono text-slate-600 tabular-nums whitespace-nowrap">
                                {t.usciteCount} usc. ·{' '}
                                <strong className="text-slate-900">
                                  {formatHours(t.oreTotali)}
                                </strong>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    <section className="border border-slate-200 rounded-xl p-4 space-y-2">
                      <h4 className="text-xs font-semibold text-slate-900">
                        Andamento mensile (commesse cumulative)
                      </h4>
                      {detailData.monthlyHours.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Nessuna uscita registrata.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {detailData.monthlyHours.map((m) => (
                            <div
                              key={m.monthKey}
                              className="py-2 flex items-center justify-between gap-2 text-xs font-mono tabular-nums"
                            >
                              <span className="text-slate-700 font-semibold">
                                {m.monthKey}
                              </span>
                              <span className="text-slate-600">
                                {m.usciteCount} usc. ·{' '}
                                <strong className="text-slate-900">
                                  {formatHours(m.oreUomo)}
                                </strong>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Lavorazioni interne (100% Admin) */}
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-semibold text-slate-900">
                          Lavorazioni interne ({detailData.workOrders.length})
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          Opzionale: usa le lavorazioni per tracciare singoli ticket/siti dentro una commessa cumulativa.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={openNewWoForm}
                        className="inline-flex items-center gap-1.5 min-h-[32px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Nuova lavorazione</span>
                      </button>
                    </div>

                    {woFormOpen && (
                      <form
                        onSubmit={handleSaveWorkOrder}
                        className="rounded-xl border border-slate-300 bg-slate-50 p-3 space-y-3"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            required
                            value={woTitolo}
                            onChange={(e) => setWoTitolo(e.target.value)}
                            placeholder="Titolo lavorazione * (es. Sostituzione UPS)"
                            className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          />
                          <input
                            type="text"
                            value={woTk}
                            onChange={(e) => setWoTk(e.target.value)}
                            placeholder="Rif. Ticket / TK (opzionale)"
                            className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
                          />
                          <input
                            type="text"
                            value={woSito}
                            onChange={(e) => setWoSito(e.target.value)}
                            placeholder="Sito / Impianto (opzionale)"
                            className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          />
                          <select
                            value={woStato}
                            onChange={(e) =>
                              setWoStato(e.target.value as CommessaStatoPortale)
                            }
                            className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                          >
                            {COMMESSA_STATI_PORTALE.map((s) => (
                              <option key={s} value={s}>
                                {COMMESSA_STATO_PORTALE_LABELS[s]}
                              </option>
                            ))}
                          </select>
                        </div>
                        <textarea
                          rows={2}
                          value={woNote}
                          onChange={(e) => setWoNote(e.target.value)}
                          placeholder="Note Admin lavorazione..."
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setWoFormOpen(false)}
                            className="min-h-[32px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                          >
                            Annulla
                          </button>
                          <button
                            type="submit"
                            disabled={savingWo}
                            className="min-h-[32px] px-3 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {savingWo ? 'Salvataggio...' : 'Salva lavorazione'}
                          </button>
                        </div>
                      </form>
                    )}

                    {detailData.workOrders.length > 0 && (
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                        {detailData.workOrders.map((wo) => (
                          <div
                            key={wo.workOrderId}
                            className="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-slate-900">
                                  {wo.titolo}
                                </span>
                                {wo.riferimentoTk && (
                                  <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                    {wo.riferimentoTk}
                                  </span>
                                )}
                                <span
                                  className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${getStatoPortaleBadgeClass(
                                    wo.statoAdmin
                                  )}`}
                                >
                                  {COMMESSA_STATO_PORTALE_LABELS[wo.statoAdmin]}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {wo.sitoSpecifico
                                  ? `Sito: ${wo.sitoSpecifico} · `
                                  : ''}
                                {wo.usciteCount || 0} uscite ·{' '}
                                {wo.personeUniche || 0} tecnici ·{' '}
                                {formatHours(wo.oreUomo || 0)}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {onPlanTaskFromCommessa && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onPlanTaskFromCommessa({
                                      commessaCode:
                                        detailData.commessa.commessaCode,
                                      descrizione: [
                                        wo.riferimentoTk,
                                        wo.sitoSpecifico,
                                        wo.titolo,
                                      ]
                                        .filter(Boolean)
                                        .join(' - '),
                                      colorId: detailData.commessa.colorId,
                                      workOrderId: wo.workOrderId,
                                    });
                                    setDetailCode(null);
                                  }}
                                  className="min-h-[30px] px-2.5 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800 cursor-pointer"
                                >
                                  Pianifica
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditWoForm(wo)}
                                className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                              >
                                Modifica
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteWorkOrder(wo)}
                                className="w-7 h-7 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 flex items-center justify-center cursor-pointer"
                                title="Elimina lavorazione"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Cronologia Uscite e Note Tecnici */}
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <h4 className="text-xs font-semibold text-slate-900">
                      Cronologia uscite in calendario ({detailData.tasks.length})
                    </h4>
                    {detailData.tasks.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Nessuna uscita pianificata su questa commessa.
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                        {detailData.tasks.map((t) => {
                          const tAsgs = detailData.assignments.filter(
                            (a) => a.taskId === t.taskId
                          );
                          return (
                            <div
                              key={t.taskId}
                              className="p-3 bg-white space-y-1.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="font-mono text-[11px] text-slate-600 tabular-nums">
                                  <strong className="text-slate-900">
                                    {formatDateIt(t.inizioMs)}
                                  </strong>{' '}
                                  · {formatTimeIt(t.inizioMs)}–
                                  {formatTimeIt(t.fineMs)} · {t.taskCode}
                                </div>
                                <StatusIndicator status={t.statoPrevalente} />
                              </div>
                              <p className="font-semibold text-slate-900">
                                {t.descrizione}
                              </p>
                              <p className="text-[11px] text-slate-600">
                                Squadra:{' '}
                                {t.assignedNames.join(', ') || 'Da assegnare'}
                              </p>
                              {tAsgs.some((a) => a.noteTecnico.trim()) && (
                                <div className="mt-1 rounded-lg bg-slate-50 p-2 space-y-1 text-[11px] text-slate-700">
                                  {tAsgs
                                    .filter((a) => a.noteTecnico.trim())
                                    .map((a) => (
                                      <p key={a.assignmentId}>
                                        <strong>{a.technicianName}:</strong>{' '}
                                        {a.noteTecnico}
                                      </p>
                                    ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Materiali & Foto Drive */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <section className="border border-slate-200 rounded-xl p-4 space-y-2">
                      <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5" />
                        <span>
                          Materiali scaricati ({detailData.usedMaterials.length})
                        </span>
                      </h4>
                      {detailData.usedMaterials.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Nessun materiale.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100 text-xs">
                          {detailData.usedMaterials.map((m) => (
                            <div
                              key={m.usedId}
                              className="py-1.5 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-mono font-semibold text-slate-900 truncate">
                                  {m.codiceArticolo}
                                </p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {m.descrizioneArticolo}
                                </p>
                              </div>
                              <span className="font-mono font-semibold text-slate-900 shrink-0">
                                {m.quantita} {m.unitaMisura}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    <section className="border border-slate-200 rounded-xl p-4 space-y-2">
                      <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                        <Camera className="w-3.5 h-3.5" />
                        <span>
                          Foto Google Drive ({detailData.photos.length})
                        </span>
                      </h4>
                      {detailData.photos.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Nessuna foto caricata.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100 text-xs">
                          {detailData.photos.map((p) => (
                            <div
                              key={p.photoId}
                              className="py-1.5 flex items-center justify-between gap-2"
                            >
                              <span className="truncate text-slate-800">
                                {p.fileName}
                              </span>
                              <a
                                href={p.driveWebViewLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-slate-900 font-semibold hover:underline shrink-0"
                              >
                                <span>Apri</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
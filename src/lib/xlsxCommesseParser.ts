import { readSheet } from 'read-excel-file/browser';
import type { CommessaRecord, OdlRecord } from '../types/domain';

export type ParsedCommessaImportRow = Pick<
  CommessaRecord,
  | 'commessaCode'
  | 'odlCode'
  | 'descrizione'
  | 'garaAppalto'
  | 'ragioneSociale'
  | 'statoErp'
  | 'assistenteNome'
  | 'dataInizio'
  | 'erpRowHash'
>;

export interface ParsedCommesseFileSummary {
  totalRowsRead: number;
  validRows: ParsedCommessaImportRow[];
  countsByStato: Record<string, number>;
}

export interface ParsedOdlFileSummary {
  totalRowsRead: number;
  validRows: OdlRecord[];
  countsByTipo: Record<string, number>;
}

function normalizeHeader(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\u00A0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function cleanTextCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDateCell(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000) {
    // Numero seriale Excel (base 1899-12-30)
    const dt = new Date(Math.round((raw - 25569) * 86400 * 1000));
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString().slice(0, 10);
    }
  }
  const str = cleanTextCell(raw);
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const itMatch = str.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
  if (itMatch) {
    return `${itMatch[3]}-${itMatch[2].padStart(2, '0')}-${itMatch[1].padStart(2, '0')}`;
  }
  return str.slice(0, 20);
}

/**
 * Hash FNV-1a leggero e deterministico per rilevare modifiche tra un import XLSX e il successivo.
 */
function computeRowHash(parts: string[]): string {
  const input = parts.join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

function findColumnIndex(
  headersNorm: string[],
  candidates: string[]
): number {
  for (const cand of candidates) {
    const idx = headersNorm.indexOf(cand);
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Legge il file "Lista Commesse*.xlsx" nel browser.
 */
export async function parseCommesseXlsxFile(
  file: File
): Promise<ParsedCommesseFileSummary> {
  const rows = await readSheet(file);
  if (!rows || rows.length < 2) {
    throw new Error('Il file Excel selezionato è vuoto o non contiene righe dati.');
  }

  const headersNorm = rows[0].map(normalizeHeader);
  const idxNr = findColumnIndex(headersNorm, ['nr.', 'nr', 'codice commessa', 'commessa']);
  const idxOdl = findColumnIndex(headersNorm, ['ordine di lavoro', 'odl']);
  const idxDesc = findColumnIndex(headersNorm, ['descrizione']);
  const idxGara = findColumnIndex(headersNorm, ['gara/appalto no.', 'gara/appalto no', 'gara/appalto']);
  const idxCommittente = findColumnIndex(headersNorm, ['ragione sociale committente', 'committente']);
  const idxStato = findColumnIndex(headersNorm, ['stato']);
  const idxAssistente = findColumnIndex(headersNorm, ['assistente nome', 'assistente']);
  const idxDataInizio = findColumnIndex(headersNorm, ['data inizio']);

  if (idxNr < 0 || idxOdl < 0 || idxDesc < 0) {
    throw new Error(
      'Formato non riconosciuto per Lista Commesse. Verifica che siano presenti almeno le colonne: "Ordine di Lavoro", "Nr.", "Descrizione".'
    );
  }

  const byCode = new Map<string, ParsedCommessaImportRow>();
  const countsByStato: Record<string, number> = {};

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;

    const commessaCode = cleanTextCell(row[idxNr]).toUpperCase();
    if (!commessaCode) continue;

    const odlCode = cleanTextCell(row[idxOdl]).toUpperCase();
    const descrizione = cleanTextCell(row[idxDesc]);
    const garaAppalto = idxGara >= 0 ? cleanTextCell(row[idxGara]).toUpperCase() : '';
    const ragioneSociale = idxCommittente >= 0 ? cleanTextCell(row[idxCommittente]) : '';
    const statoErp = (idxStato >= 0 ? cleanTextCell(row[idxStato]) : '') || 'Rilasciata';
    const assistenteNome = idxAssistente >= 0 ? cleanTextCell(row[idxAssistente]) : '';
    const dataInizio = idxDataInizio >= 0 ? cleanDateCell(row[idxDataInizio]) : '';

    const erpRowHash = computeRowHash([
      commessaCode,
      odlCode,
      descrizione,
      garaAppalto,
      ragioneSociale,
      statoErp,
      assistenteNome,
      dataInizio,
    ]);

    byCode.set(commessaCode, {
      commessaCode,
      odlCode,
      descrizione,
      garaAppalto,
      ragioneSociale,
      statoErp,
      assistenteNome,
      dataInizio,
      erpRowHash,
    });
  }

  const validRows = Array.from(byCode.values());
  for (const r of validRows) {
    countsByStato[r.statoErp] = (countsByStato[r.statoErp] || 0) + 1;
  }

  return {
    totalRowsRead: rows.length - 1,
    validRows,
    countsByStato,
  };
}

/**
 * Legge il file "Lista Ordini di Lavoro*.xlsx" nel browser.
 */
export async function parseOdlXlsxFile(
  file: File
): Promise<ParsedOdlFileSummary> {
  const rows = await readSheet(file);
  if (!rows || rows.length < 2) {
    throw new Error('Il file Excel ODL selezionato è vuoto o non contiene righe dati.');
  }

  const headersNorm = rows[0].map(normalizeHeader);
  const idxNr = findColumnIndex(headersNorm, ['nr.', 'nr', 'ordine di lavoro']);
  const idxDesc = findColumnIndex(headersNorm, ['descrizione']);
  const idxTipo = findColumnIndex(headersNorm, ['tipo']);
  const idxStato = findColumnIndex(headersNorm, ['stato']);
  const idxGara = findColumnIndex(headersNorm, ['gara/appalto no.', 'gara/appalto no']);
  const idxCommittente = findColumnIndex(headersNorm, ['ragione sociale committente']);
  const idxTipTecnica = findColumnIndex(headersNorm, ['descrizione tipologia tecnica', 'tipologia tecnica']);
  const idxSettore = findColumnIndex(headersNorm, ['settore di business qlik', 'settore di business']);
  const idxDataInizio = findColumnIndex(headersNorm, ['data inizio']);

  if (idxNr < 0 || idxDesc < 0 || idxTipo < 0) {
    throw new Error(
      'Formato non riconosciuto per Lista Ordini di Lavoro. Verifica che siano presenti almeno le colonne: "Nr.", "Descrizione", "Tipo".'
    );
  }

  const byCode = new Map<string, OdlRecord>();
  const countsByTipo: Record<string, number> = {};

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;

    const odlCode = cleanTextCell(row[idxNr]).toUpperCase();
    if (!odlCode) continue;

    const descrizione = cleanTextCell(row[idxDesc]);
    const tipo = cleanTextCell(row[idxTipo]);
    const statoErp = idxStato >= 0 ? cleanTextCell(row[idxStato]) : '';
    const garaAppalto = idxGara >= 0 ? cleanTextCell(row[idxGara]).toUpperCase() : '';
    const ragioneSociale = idxCommittente >= 0 ? cleanTextCell(row[idxCommittente]) : '';
    const tipologiaTecnica = idxTipTecnica >= 0 ? cleanTextCell(row[idxTipTecnica]) : '';
    const settoreBusiness = idxSettore >= 0 ? cleanTextCell(row[idxSettore]) : '';
    const dataInizio = idxDataInizio >= 0 ? cleanDateCell(row[idxDataInizio]) : '';

    const erpRowHash = computeRowHash([
      odlCode,
      descrizione,
      tipo,
      statoErp,
      garaAppalto,
      ragioneSociale,
      tipologiaTecnica,
      settoreBusiness,
      dataInizio,
    ]);

    byCode.set(odlCode, {
      odlCode,
      descrizione,
      tipo,
      statoErp,
      garaAppalto,
      ragioneSociale,
      tipologiaTecnica,
      settoreBusiness,
      dataInizio,
      erpRowHash,
    });
  }

  const validRows = Array.from(byCode.values());
  for (const r of validRows) {
    const tKey = r.tipo || 'Altro';
    countsByTipo[tKey] = (countsByTipo[tKey] || 0) + 1;
  }

  return {
    totalRowsRead: rows.length - 1,
    validRows,
    countsByTipo,
  };
}

/**
 * Calcola il delta delle commesse da inviare a D1:
 * - Di default salta le commesse "Terminata" non ancora presenti sul portale.
 * - Se una commessa è già sul portale e su Excel diventa "Terminata", la aggiorna.
 * - Salta qualsiasi riga il cui hash è identico a quello già salvato su D1.
 */
export function computeCommesseImportDelta(params: {
  parsedRows: ParsedCommessaImportRow[];
  existingHashes: Record<string, string>;
  includeNewTerminated: boolean;
}): {
  toUpsert: ParsedCommessaImportRow[];
  newCount: number;
  updatedCount: number;
  unchangedCount: number;
  skippedTerminatedCount: number;
} {
  const { parsedRows, existingHashes, includeNewTerminated } = params;
  const toUpsert: ParsedCommessaImportRow[] = [];
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let skippedTerminatedCount = 0;

  for (const row of parsedRows) {
    const existingHash = existingHashes[row.commessaCode];
    const existsInDb = existingHash !== undefined;
    const isTerminata = row.statoErp.toLowerCase() === 'terminata';

    if (!existsInDb && isTerminata && !includeNewTerminated) {
      skippedTerminatedCount += 1;
      continue;
    }

    if (existsInDb && existingHash === row.erpRowHash) {
      unchangedCount += 1;
      continue;
    }

    if (existsInDb) {
      updatedCount += 1;
    } else {
      newCount += 1;
    }
    toUpsert.push(row);
  }

  return {
    toUpsert,
    newCount,
    updatedCount,
    unchangedCount,
    skippedTerminatedCount,
  };
}

export function computeOdlImportDelta(params: {
  parsedRows: OdlRecord[];
  existingHashes: Record<string, string>;
}): {
  toUpsert: OdlRecord[];
  newCount: number;
  updatedCount: number;
  unchangedCount: number;
} {
  const { parsedRows, existingHashes } = params;
  const toUpsert: OdlRecord[] = [];
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  for (const row of parsedRows) {
    const existingHash = existingHashes[row.odlCode];
    const existsInDb = existingHash !== undefined;

    if (existsInDb && existingHash === row.erpRowHash) {
      unchangedCount += 1;
      continue;
    }
    if (existsInDb) updatedCount += 1;
    else newCount += 1;
    toUpsert.push(row);
  }

  return { toUpsert, newCount, updatedCount, unchangedCount };
}
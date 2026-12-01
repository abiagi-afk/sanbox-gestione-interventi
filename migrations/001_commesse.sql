-- ============================================================================
-- MIGRATION 001: Portale Commesse, Ordini di Lavoro (ODL) e Lavorazioni Interne
-- Database Cloudflare D1: gestione-interventi-sandbox-db (binding: DB)
-- ============================================================================

-- 1. Ordini di Lavoro (da "Lista Ordini di Lavoro*.xlsx")
CREATE TABLE IF NOT EXISTS site_odl (
  odl_code TEXT PRIMARY KEY,
  descrizione TEXT NOT NULL DEFAULT '',
  tipo TEXT NOT NULL DEFAULT '',                 -- Specifico | Globale | Olia
  stato_erp TEXT NOT NULL DEFAULT '',            -- Rilasciato | Aperto
  gara_appalto TEXT NOT NULL DEFAULT '',
  ragione_sociale TEXT NOT NULL DEFAULT '',
  tipologia_tecnica TEXT NOT NULL DEFAULT '',
  settore_business TEXT NOT NULL DEFAULT '',
  data_inizio TEXT NOT NULL DEFAULT '',
  erp_row_hash TEXT NOT NULL DEFAULT '',
  last_xlsx_sync_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 2. Anagrafica Commesse (da "Lista Commesse*.xlsx" + campi regia Admin)
CREATE TABLE IF NOT EXISTS site_commesse (
  commessa_code TEXT PRIMARY KEY,                -- Colonna "Nr." (univoca)

  -- Colonne gestionale (aggiornate ad ogni import XLSX)
  odl_code TEXT NOT NULL DEFAULT '',             -- Colonna "Ordine di Lavoro"
  descrizione TEXT NOT NULL DEFAULT '',          -- Colonna "Descrizione"
  gara_appalto TEXT NOT NULL DEFAULT '',         -- Colonna "Gara/Appalto No."
  ragione_sociale TEXT NOT NULL DEFAULT '',      -- Colonna "Ragione Sociale Committente"
  stato_erp TEXT NOT NULL DEFAULT 'Rilasciata',  -- Colonna "Stato" (Rilasciata | Aperta | Terminata)
  assistente_nome TEXT NOT NULL DEFAULT '',      -- Colonna "Assistente Nome"
  data_inizio TEXT NOT NULL DEFAULT '',          -- Colonna "Data Inizio" (YYYY-MM-DD)
  erp_row_hash TEXT NOT NULL DEFAULT '',         -- Hash per import solo delta
  last_xlsx_sync_at TEXT NOT NULL DEFAULT '',

  -- Colonne regia 100% Admin (mai sovrascritte dall'import XLSX)
  stato_portale TEXT NOT NULL DEFAULT 'da_pianificare', -- da_pianificare | in_corso | sospesa | chiusa
  color_id TEXT NOT NULL DEFAULT 'peacock',
  note_admin TEXT NOT NULL DEFAULT '',

  created_by_uid TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 3. Lavorazioni interne (per commesse cumulative/annuali, gestione 100% Admin)
CREATE TABLE IF NOT EXISTS site_work_orders (
  work_order_id TEXT PRIMARY KEY,
  commessa_code TEXT NOT NULL,
  riferimento_tk TEXT NOT NULL DEFAULT '',
  titolo TEXT NOT NULL,
  sito_specifico TEXT NOT NULL DEFAULT '',
  stato_admin TEXT NOT NULL DEFAULT 'da_pianificare', -- da_pianificare | in_corso | sospesa | chiusa
  note_admin TEXT NOT NULL DEFAULT '',
  created_by_uid TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 4. Aggancio leggero su site_tasks (zero impatto su calendario, Drive e Sheets)
ALTER TABLE site_tasks ADD COLUMN commessa_mancante INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site_tasks ADD COLUMN work_order_id TEXT NOT NULL DEFAULT '';

-- 5. Indici mirati per filtri veloci e basso consumo letture D1
CREATE INDEX IF NOT EXISTS idx_commesse_stato_erp ON site_commesse (stato_erp);
CREATE INDEX IF NOT EXISTS idx_commesse_odl ON site_commesse (odl_code);
CREATE INDEX IF NOT EXISTS idx_commesse_committente ON site_commesse (ragione_sociale);
CREATE INDEX IF NOT EXISTS idx_commesse_gara ON site_commesse (gara_appalto);
CREATE INDEX IF NOT EXISTS idx_commesse_assistente ON site_commesse (assistente_nome);
CREATE INDEX IF NOT EXISTS idx_commesse_stato_portale ON site_commesse (stato_portale);

CREATE INDEX IF NOT EXISTS idx_odl_tipo ON site_odl (tipo);
CREATE INDEX IF NOT EXISTS idx_odl_settore ON site_odl (settore_business);
CREATE INDEX IF NOT EXISTS idx_odl_committente ON site_odl (ragione_sociale);

CREATE INDEX IF NOT EXISTS idx_wo_commessa ON site_work_orders (commessa_code);

CREATE INDEX IF NOT EXISTS idx_tasks_commessa ON site_tasks (commessa);
CREATE INDEX IF NOT EXISTS idx_tasks_work_order ON site_tasks (work_order_id);
CREATE INDEX IF NOT EXISTS idx_asg_task_id ON site_assignments (task_id);
CREATE INDEX IF NOT EXISTS idx_asg_commessa ON site_assignments (commessa);
CREATE INDEX IF NOT EXISTS idx_mat_commessa ON site_used_materials (commessa);
CREATE INDEX IF NOT EXISTS idx_photos_commessa ON site_intervention_photos (commessa);

-- 6. Censimento automatico delle commesse già presenti nei task storici
INSERT OR IGNORE INTO site_commesse (
  commessa_code,
  stato_erp,
  stato_portale,
  created_at,
  updated_at
)
SELECT
  UPPER(TRIM(commessa)),
  'Rilasciata',
  'in_corso',
  COALESCE(MIN(created_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  COALESCE(MAX(updated_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM site_tasks
WHERE TRIM(commessa) <> ''
GROUP BY UPPER(TRIM(commessa));
import { Hono, type Context } from 'hono';
import type { VerifyBearerFn, VerifiedServerUser } from './dataRouter.ts';
import {
  BOOTSTRAPPED_ADMIN_EMAILS,
  canonicalSiteBaseEmail,
  canonicalTechnicianKey,
  COMMESSA_STATI_PORTALE,
  findStaffMemberByAnyEmail,
  TASK_COLOR_IDS,
  VALIDATION_LIMITS,
} from '../types/siteHelpers.ts';
import type {
  CommessaStatoPortale,
  StaffMember,
  TaskColorId,
} from '../types/siteHelpers.ts';
import {
  getRawD1Database,
  getReadyD1Pool,
  mapAssignmentRow,
  mapCommessaRow,
  mapCommessaSummaryRow,
  mapDirectoryRow,
  mapInterventionPhotoRow,
  mapOdlSummaryRow,
  mapTaskRow,
  mapUsedMaterialRow,
  mapWorkOrderRow,
  type D1Pool,
} from './d1Db.ts';

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  const trimmed = String(val ?? '').trim();
  if (!trimmed && fallback) return fallback.slice(0, maxLen);
  return trimmed.slice(0, maxLen);
}

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, VALIDATION_LIMITS.ID_MAX_LEN);
}

async function resolveAdminCaller(
  pool: D1Pool,
  user: VerifiedServerUser
): Promise<{ isAdmin: boolean; directory: StaffMember[] }> {
  const email = user.email.trim().toLowerCase();
  const canonical = canonicalSiteBaseEmail(email);
  const directory = (
    await pool.query(`SELECT * FROM site_directory ORDER BY cognome ASC, nome ASC`)
  ).rows.map(mapDirectoryRow);

  if ((BOOTSTRAPPED_ADMIN_EMAILS as readonly string[]).includes(canonical)) {
    return { isAdmin: true, directory };
  }

  const adminGrant = await pool.query(
    `SELECT uid FROM site_admins WHERE uid = $1 LIMIT 1`,
    [user.uid]
  );
  if (adminGrant.rowCount && adminGrant.rowCount > 0) {
    return { isAdmin: true, directory };
  }

  const matched =
    directory.find((m) => m.linkedUid === user.uid) ||
    findStaffMemberByAnyEmail(email, directory);
  if (matched && matched.role === 'admin' && matched.active) {
    return { isAdmin: true, directory };
  }

  return { isAdmin: false, directory };
}

export function createCommesseRouter(params: {
  verifyBearerToken: VerifyBearerFn;
}): Hono {
  const { verifyBearerToken } = params;
  const app = new Hono();

  async function requireAdminContext(c: Context): Promise<
    | {
      ok: true;
      pool: D1Pool;
      user: VerifiedServerUser;
      directory: StaffMember[];
    }
    | { ok: false; response: Response }
  > {
    const verified = await verifyBearerToken(c.req.header('authorization'));
    if (!verified) {
      return {
        ok: false,
        response: c.json({ error: 'Autenticazione Google richiesta.' }, 401),
      };
    }

    const pool = await getReadyD1Pool();
    if (!pool) {
      return {
        ok: false,
        response: c.json(
          { error: 'Database Cloudflare D1 non disponibile.' },
          500
        ),
      };
    }

    const { isAdmin, directory } = await resolveAdminCaller(pool, verified.user);
    if (!isAdmin) {
      return {
        ok: false,
        response: c.json({ error: 'Sezione riservata agli Admin.' }, 403),
      };
    }

    return { ok: true, pool, user: verified.user, directory };

    type CommesseQueryFilters = {
      q: string;
      commessaCodeQ: string;
      descrizioneQ: string;
      odlCode: string;
      garaAppalto: string;
      ragioneSociale: string;
      assistenteNome: string;
      statoErp: string;
      statoPortale: string;
      odlTipo: string;
      settoreBusiness: string;
      onlyWithActivity: boolean;
    };

    function readCommesseQueryFilters(c: Context): CommesseQueryFilters {
      return {
        q: (c.req.query('q') || '').trim(),
        commessaCodeQ: (c.req.query('commessaCodeQ') || '').trim(),
        descrizioneQ: (c.req.query('descrizioneQ') || '').trim(),
        odlCode: (c.req.query('odlCode') || '').trim(),
        garaAppalto: (c.req.query('garaAppalto') || '').trim(),
        ragioneSociale: (c.req.query('ragioneSociale') || '').trim(),
        assistenteNome: (c.req.query('assistenteNome') || '').trim(),
        statoErp: (c.req.query('statoErp') ?? 'Rilasciata').trim(),
        statoPortale: (c.req.query('statoPortale') || '').trim(),
        odlTipo: (c.req.query('odlTipo') || '').trim(),
        settoreBusiness: (c.req.query('settoreBusiness') || '').trim(),
        onlyWithActivity: c.req.query('onlyWithActivity') === '1',
      };
    }

    function buildCommesseWhere(
      f: CommesseQueryFilters,
      excludeKey?: keyof CommesseQueryFilters
    ): { whereSql: string; paramsArr: unknown[] } {
      const whereParts: string[] = [];
      const paramsArr: unknown[] = [];
      const pushParam = (val: unknown) => {
        paramsArr.push(val);
        return `$${paramsArr.length}`;
      };

      const pushMultiEq = (colExpr: string, rawVal: string) => {
        if (!rawVal || rawVal === 'ALL') return;
        const values = rawVal
          .split('||')
          .map((v) => v.trim())
          .filter((v) => v && v !== 'ALL')
          .slice(0, 40);
        if (values.length === 0) return;
        if (values.length === 1) {
          whereParts.push(`${colExpr} = ${pushParam(values[0])}`);
        } else {
          const placeholders = values.map((v) => pushParam(v)).join(', ');
          whereParts.push(`${colExpr} IN (${placeholders})`);
        }
      };

      if (excludeKey !== 'statoErp') {
        pushMultiEq('c.stato_erp', f.statoErp);
      }
      if (excludeKey !== 'statoPortale') {
        pushMultiEq('c.stato_portale', f.statoPortale);
      }
      if (excludeKey !== 'odlCode') {
        pushMultiEq('c.odl_code', f.odlCode);
      }
      if (excludeKey !== 'garaAppalto') {
        pushMultiEq('c.gara_appalto', f.garaAppalto);
      }
      if (excludeKey !== 'ragioneSociale') {
        pushMultiEq('c.ragione_sociale', f.ragioneSociale);
      }
      if (excludeKey !== 'assistenteNome') {
        pushMultiEq('c.assistente_nome', f.assistenteNome);
      }
      if (excludeKey !== 'odlTipo') {
        pushMultiEq('o.tipo', f.odlTipo);
      }
      if (excludeKey !== 'settoreBusiness') {
        pushMultiEq('o.settore_business', f.settoreBusiness);
      }
      if (f.onlyWithActivity) {
        whereParts.push(
          `EXISTS (SELECT 1 FROM site_tasks t_ex WHERE UPPER(TRIM(t_ex.commessa)) = c.commessa_code)`
        );
      }
      if (excludeKey !== 'commessaCodeQ' && f.commessaCodeQ) {
        whereParts.push(
          `UPPER(c.commessa_code) LIKE ${pushParam(
            `%${f.commessaCodeQ.toUpperCase()}%`
          )}`
        );
      }
      if (excludeKey !== 'descrizioneQ' && f.descrizioneQ) {
        whereParts.push(
          `UPPER(c.descrizione) LIKE ${pushParam(
            `%${f.descrizioneQ.toUpperCase()}%`
          )}`
        );
      }
      if (f.q) {
        const likePh = pushParam(`%${f.q.toUpperCase()}%`);
        whereParts.push(
          `(UPPER(c.commessa_code) LIKE ${likePh} OR UPPER(c.descrizione) LIKE ${likePh} OR UPPER(c.odl_code) LIKE ${likePh} OR UPPER(c.gara_appalto) LIKE ${likePh} OR UPPER(c.ragione_sociale) LIKE ${likePh} OR UPPER(c.assistente_nome) LIKE ${likePh} OR UPPER(c.note_admin) LIKE ${likePh})`
        );
      }

      return {
        whereSql:
          whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '',
        paramsArr,
      };
    }
  }

  // -------------------------------------------------------------------------
  // 1. Opzioni dinamiche per i menu a tendina dei filtri
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // 1. Opzioni dinamiche a cascata per i filtri stile Excel
  // -------------------------------------------------------------------------
  type CommesseQueryFilters = {
    q: string;
    commessaCodeQ: string;
    descrizioneQ: string;
    odlCode: string;
    garaAppalto: string;
    ragioneSociale: string;
    assistenteNome: string;
    statoErp: string;
    statoPortale: string;
    odlTipo: string;
    settoreBusiness: string;
    onlyWithActivity: boolean;
  };

  function readCommesseQueryFilters(c: Context): CommesseQueryFilters {
    return {
      q: (c.req.query('q') || '').trim(),
      commessaCodeQ: (c.req.query('commessaCodeQ') || '').trim(),
      descrizioneQ: (c.req.query('descrizioneQ') || '').trim(),
      odlCode: (c.req.query('odlCode') || '').trim(),
      garaAppalto: (c.req.query('garaAppalto') || '').trim(),
      ragioneSociale: (c.req.query('ragioneSociale') || '').trim(),
      assistenteNome: (c.req.query('assistenteNome') || '').trim(),
      statoErp: (c.req.query('statoErp') ?? 'Rilasciata').trim(),
      statoPortale: (c.req.query('statoPortale') || '').trim(),
      odlTipo: (c.req.query('odlTipo') || '').trim(),
      settoreBusiness: (c.req.query('settoreBusiness') || '').trim(),
      onlyWithActivity: c.req.query('onlyWithActivity') === '1',
    };
  }

  function buildCommesseWhere(
    f: CommesseQueryFilters,
    excludeKey?: keyof CommesseQueryFilters
  ): { whereSql: string; paramsArr: unknown[] } {
    const whereParts: string[] = [];
    const paramsArr: unknown[] = [];
    const pushParam = (val: unknown) => {
      paramsArr.push(val);
      return `$${paramsArr.length}`;
    };

    const pushMultiEq = (colExpr: string, rawVal: string) => {
      if (!rawVal || rawVal === 'ALL') return;
      const values = rawVal
        .split('||')
        .map((v) => v.trim())
        .filter((v) => v && v !== 'ALL')
        .slice(0, 40);
      if (values.length === 0) return;
      if (values.length === 1) {
        whereParts.push(`${colExpr} = ${pushParam(values[0])}`);
      } else {
        const placeholders = values.map((v) => pushParam(v)).join(', ');
        whereParts.push(`${colExpr} IN (${placeholders})`);
      }
    };

    if (excludeKey !== 'statoErp') {
      pushMultiEq('c.stato_erp', f.statoErp);
    }
    if (excludeKey !== 'statoPortale') {
      pushMultiEq('c.stato_portale', f.statoPortale);
    }
    if (excludeKey !== 'odlCode') {
      pushMultiEq('c.odl_code', f.odlCode);
    }
    if (excludeKey !== 'garaAppalto') {
      pushMultiEq('c.gara_appalto', f.garaAppalto);
    }
    if (excludeKey !== 'ragioneSociale') {
      pushMultiEq('c.ragione_sociale', f.ragioneSociale);
    }
    if (excludeKey !== 'assistenteNome') {
      pushMultiEq('c.assistente_nome', f.assistenteNome);
    }
    if (excludeKey !== 'odlTipo') {
      pushMultiEq('o.tipo', f.odlTipo);
    }
    if (excludeKey !== 'settoreBusiness') {
      pushMultiEq('o.settore_business', f.settoreBusiness);
    }
    if (f.onlyWithActivity) {
      whereParts.push(
        `EXISTS (SELECT 1 FROM site_tasks t_ex WHERE UPPER(TRIM(t_ex.commessa)) = c.commessa_code)`
      );
    }
    if (excludeKey !== 'commessaCodeQ' && f.commessaCodeQ) {
      whereParts.push(
        `UPPER(c.commessa_code) LIKE ${pushParam(
          `%${f.commessaCodeQ.toUpperCase()}%`
        )}`
      );
    }
    if (excludeKey !== 'descrizioneQ' && f.descrizioneQ) {
      whereParts.push(
        `UPPER(c.descrizione) LIKE ${pushParam(
          `%${f.descrizioneQ.toUpperCase()}%`
        )}`
      );
    }
    if (f.q) {
      const likePh = pushParam(`%${f.q.toUpperCase()}%`);
      whereParts.push(
        `(UPPER(c.commessa_code) LIKE ${likePh} OR UPPER(c.descrizione) LIKE ${likePh} OR UPPER(c.odl_code) LIKE ${likePh} OR UPPER(c.gara_appalto) LIKE ${likePh} OR UPPER(c.ragione_sociale) LIKE ${likePh} OR UPPER(c.assistente_nome) LIKE ${likePh} OR UPPER(c.note_admin) LIKE ${likePh})`
      );
    }

    return {
      whereSql:
        whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '',
      paramsArr,
    };
  }

  app.get('/commesse/filters', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;
    const { pool } = ctx;

    const filters = readCommesseQueryFilters(c);

    const queryFacet = async (
      colExpr: string,
      excludeKey: keyof CommesseQueryFilters
    ): Promise<string[]> => {
      const { whereSql, paramsArr } = buildCommesseWhere(filters, excludeKey);
      const nonEmptyCond = `(${colExpr} IS NOT NULL AND ${colExpr} <> '')`;
      const fullWhere = whereSql
        ? `${whereSql} AND ${nonEmptyCond}`
        : `WHERE ${nonEmptyCond}`;
      const res = await pool.query(
        `SELECT DISTINCT ${colExpr} AS v
         FROM site_commesse c
         LEFT JOIN site_odl o ON o.odl_code = c.odl_code
         ${fullWhere}
         ORDER BY v ASC`,
        paramsArr
      );
      return res.rows.map((r) => String(r.v || '')).filter(Boolean);
    };

    try {
      const [
        committenti,
        gare,
        odlCodes,
        assistenti,
        statiErp,
        odlTipi,
        settoriBusiness,
        statiPortale,
      ] = await Promise.all([
        queryFacet('c.ragione_sociale', 'ragioneSociale'),
        queryFacet('c.gara_appalto', 'garaAppalto'),
        queryFacet('c.odl_code', 'odlCode'),
        queryFacet('c.assistente_nome', 'assistenteNome'),
        queryFacet('c.stato_erp', 'statoErp'),
        queryFacet('o.tipo', 'odlTipo'),
        queryFacet('o.settore_business', 'settoreBusiness'),
        queryFacet('c.stato_portale', 'statoPortale'),
      ]);

      return c.json({
        committenti,
        gare,
        odlCodes,
        assistenti,
        statiErp,
        odlTipi,
        settoriBusiness,
        statiPortale,
      });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore caricamento filtri commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 2. Ricerca veloce per Overlay nel Calendario (default: Rilasciata)
  // -------------------------------------------------------------------------
  app.get('/commesse/search', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;
    const { pool } = ctx;

    const q = (c.req.query('q') || '').trim();
    const statoErp = (c.req.query('statoErp') ?? 'Rilasciata').trim();
    const ragioneSociale = (c.req.query('ragioneSociale') || '').trim();
    const garaAppalto = (c.req.query('garaAppalto') || '').trim();
    const odlCode = (c.req.query('odlCode') || '').trim();
    const assistenteNome = (c.req.query('assistenteNome') || '').trim();
    const limit = Math.min(50, Math.max(5, Number(c.req.query('limit') || 30)));

    const whereParts: string[] = [];
    const paramsArr: unknown[] = [];
    const pushParam = (val: unknown) => {
      paramsArr.push(val);
      return `$${paramsArr.length}`;
    };

    if (statoErp && statoErp !== 'ALL') {
      whereParts.push(`c.stato_erp = ${pushParam(statoErp)}`);
    }
    if (ragioneSociale && ragioneSociale !== 'ALL') {
      whereParts.push(`c.ragione_sociale = ${pushParam(ragioneSociale)}`);
    }
    if (garaAppalto && garaAppalto !== 'ALL') {
      whereParts.push(`c.gara_appalto = ${pushParam(garaAppalto)}`);
    }
    if (odlCode && odlCode !== 'ALL') {
      whereParts.push(`c.odl_code = ${pushParam(odlCode)}`);
    }
    if (assistenteNome && assistenteNome !== 'ALL') {
      whereParts.push(`c.assistente_nome = ${pushParam(assistenteNome)}`);
    }
    if (q) {
      const likePh = pushParam(`%${q.toUpperCase()}%`);
      whereParts.push(
        `(UPPER(c.commessa_code) LIKE ${likePh} OR UPPER(c.descrizione) LIKE ${likePh} OR UPPER(c.odl_code) LIKE ${likePh} OR UPPER(c.gara_appalto) LIKE ${likePh} OR UPPER(c.ragione_sociale) LIKE ${likePh} OR UPPER(c.assistente_nome) LIKE ${likePh})`
      );
    }

    const whereSql =
      whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const limitPh = pushParam(limit);

    try {
      const rowsRes = await pool.query(
        `SELECT
           c.*,
           o.descrizione AS odl_descrizione,
           o.tipo AS odl_tipo,
           o.settore_business AS odl_settore_business,
           o.tipologia_tecnica AS odl_tipologia_tecnica
         FROM site_commesse c
         LEFT JOIN site_odl o ON o.odl_code = c.odl_code
         ${whereSql}
         ORDER BY c.data_inizio DESC, c.commessa_code ASC
         LIMIT ${limitPh}`,
        paramsArr
      );
      return c.json({ items: rowsRes.rows.map(mapCommessaRow) });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Errore ricerca commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 3. Mappa { commessa_code -> erp_row_hash } per import XLSX "solo delta"
  // -------------------------------------------------------------------------
  app.get('/commesse/hashes', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    try {
      const r = await ctx.pool.query(
        `SELECT commessa_code, erp_row_hash FROM site_commesse`
      );
      const hashes: Record<string, string> = {};
      for (const row of r.rows) {
        hashes[String(row.commessa_code || '')] = String(row.erp_row_hash || '');
      }
      return c.json({ hashes });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Errore lettura hash commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 4. Elenco Commesse paginato con filtri su tutte le colonne + KPI automatici
  // -------------------------------------------------------------------------
  app.get('/commesse', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;
    const { pool } = ctx;

    const filters = readCommesseQueryFilters(c);
    const page = Math.max(1, Number(c.req.query('page') || 1));
    const pageSize = Math.min(
      100,
      Math.max(10, Number(c.req.query('pageSize') || 50))
    );
    const offset = (page - 1) * pageSize;

    const { whereSql, paramsArr } = buildCommesseWhere(filters);

    try {
      const countRes = await pool.query(
        `SELECT COUNT(*) AS cnt
         FROM site_commesse c
         LEFT JOIN site_odl o ON o.odl_code = c.odl_code
         ${whereSql}`,
        paramsArr
      );
      const total = Number(countRes.rows[0]?.cnt || 0);

      const pageParams = [...paramsArr, pageSize, offset];
      const limitPh = `$${paramsArr.length + 1}`;
      const offsetPh = `$${paramsArr.length + 2}`;

      const listRes = await pool.query(
        `WITH page_rows AS (
           SELECT
             c.*,
             o.descrizione AS odl_descrizione,
             o.tipo AS odl_tipo,
             o.settore_business AS odl_settore_business,
             o.tipologia_tecnica AS odl_tipologia_tecnica
           FROM site_commesse c
           LEFT JOIN site_odl o ON o.odl_code = c.odl_code
           ${whereSql}
           ORDER BY c.data_inizio DESC, c.commessa_code ASC
           LIMIT ${limitPh} OFFSET ${offsetPh}
         ),
         task_stats AS (
           SELECT
             UPPER(TRIM(commessa)) AS code,
             COUNT(*) AS uscite_totali,
             SUM(CASE WHEN stato_prevalente = 'Completato' THEN 1 ELSE 0 END) AS uscite_completate,
             MAX(inizio_ms) AS ultima_uscita_ms
           FROM site_tasks
           WHERE UPPER(TRIM(commessa)) IN (SELECT commessa_code FROM page_rows)
           GROUP BY UPPER(TRIM(commessa))
         ),
         asg_stats AS (
           SELECT
             UPPER(TRIM(a.commessa)) AS code,
             COUNT(DISTINCT COALESCE(d.member_id, LOWER(TRIM(a.technician_email)))) AS persone_uniche,
             ROUND(SUM(CASE WHEN a.fine_ms > a.inizio_ms THEN (a.fine_ms - a.inizio_ms) / 3600000.0 ELSE 0 END), 2) AS ore_uomo_totali
           FROM site_assignments a
           LEFT JOIN site_directory d
             ON LOWER(d.email) = LOWER(TRIM(a.technician_email))
             OR LOWER(d.secondary_email) = LOWER(TRIM(a.technician_email))
           WHERE a.stato <> 'Annullato'
             AND UPPER(TRIM(a.commessa)) IN (SELECT commessa_code FROM page_rows)
           GROUP BY UPPER(TRIM(a.commessa))
         ),
         wo_stats AS (
           SELECT
             UPPER(TRIM(commessa_code)) AS code,
             COUNT(*) AS wo_totali,
             SUM(CASE WHEN stato_admin <> 'chiusa' THEN 1 ELSE 0 END) AS wo_aperte
           FROM site_work_orders
           WHERE UPPER(TRIM(commessa_code)) IN (SELECT commessa_code FROM page_rows)
           GROUP BY UPPER(TRIM(commessa_code))
         ),
         mat_stats AS (
           SELECT UPPER(TRIM(commessa)) AS code, COUNT(*) AS mat_count
           FROM site_used_materials
           WHERE UPPER(TRIM(commessa)) IN (SELECT commessa_code FROM page_rows)
           GROUP BY UPPER(TRIM(commessa))
         ),
         photo_stats AS (
           SELECT UPPER(TRIM(commessa)) AS code, COUNT(*) AS photo_count
           FROM site_intervention_photos
           WHERE UPPER(TRIM(commessa)) IN (SELECT commessa_code FROM page_rows)
           GROUP BY UPPER(TRIM(commessa))
         )
         SELECT
           p.*,
           COALESCE(ts.uscite_totali, 0) AS uscite_totali,
           COALESCE(ts.uscite_completate, 0) AS uscite_completate,
           ts.ultima_uscita_ms,
           COALESCE(ags.persone_uniche, 0) AS persone_uniche,
           COALESCE(ags.ore_uomo_totali, 0) AS ore_uomo_totali,
           COALESCE(ws.wo_totali, 0) AS wo_totali,
           COALESCE(ws.wo_aperte, 0) AS wo_aperte,
           COALESCE(ms.mat_count, 0) AS mat_count,
           COALESCE(ps.photo_count, 0) AS photo_count
         FROM page_rows p
         LEFT JOIN task_stats ts ON ts.code = p.commessa_code
         LEFT JOIN asg_stats ags ON ags.code = p.commessa_code
         LEFT JOIN wo_stats ws ON ws.code = p.commessa_code
         LEFT JOIN mat_stats ms ON ms.code = p.commessa_code
         LEFT JOIN photo_stats ps ON ps.code = p.commessa_code
         ORDER BY COALESCE(ts.ultima_uscita_ms, 0) DESC, p.data_inizio DESC, p.commessa_code ASC`,
        pageParams
      );

      return c.json({
        items: listRes.rows.map(mapCommessaSummaryRow),
        total,
        page,
        pageSize,
      });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore caricamento elenco commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 5. Import XLSX Commesse a blocchi (db.batch nativo D1, preserva campi Admin)
  // -------------------------------------------------------------------------
  app.post('/commesse/import-xlsx', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const rawDb = getRawD1Database();
    if (!rawDb) {
      return c.json({ error: 'Binding Cloudflare D1 non disponibile.' }, 500);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) {
      return c.json({ upserted: 0 });
    }
    if (items.length > 250) {
      return c.json(
        { error: 'Invia massimo 250 commesse per pacchetto.' },
        400
      );
    }

    const nowIso = new Date().toISOString();
    const stmt = rawDb.prepare(
      `INSERT INTO site_commesse (
         commessa_code, odl_code, descrizione, gara_appalto, ragione_sociale,
         stato_erp, assistente_nome, data_inizio, erp_row_hash, last_xlsx_sync_at,
         color_id, created_by_uid, created_at, updated_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         COALESCE((SELECT color_id FROM site_odl WHERE odl_code = ?), 'peacock'),
         ?, ?, ?
       )
       ON CONFLICT (commessa_code) DO UPDATE SET
         odl_code = excluded.odl_code,
         descrizione = excluded.descrizione,
         gara_appalto = excluded.gara_appalto,
         ragione_sociale = excluded.ragione_sociale,
         stato_erp = excluded.stato_erp,
         assistente_nome = excluded.assistente_nome,
         data_inizio = excluded.data_inizio,
         erp_row_hash = excluded.erp_row_hash,
         last_xlsx_sync_at = excluded.last_xlsx_sync_at,
         updated_at = excluded.updated_at`
    );
    try {
      const batchStmts: D1PreparedStatement[] = [];
      for (const item of items) {
        const raw = (item || {}) as Record<string, unknown>;
        const code = clampStr(
          String(raw.commessaCode || '').toUpperCase(),
          80
        );
        if (!code) continue;
        const odlCodeClean = clampStr(raw.odlCode, 80);
        batchStmts.push(
          stmt.bind(
            code,
            odlCodeClean,
            clampStr(raw.descrizione, 300),
            clampStr(raw.garaAppalto, 80),
            clampStr(raw.ragioneSociale, 200),
            clampStr(raw.statoErp || 'Rilasciata', 40),
            clampStr(raw.assistenteNome, 120),
            clampStr(raw.dataInizio, 30),
            clampStr(raw.erpRowHash, 120),
            nowIso,
            odlCodeClean,
            ctx.user.uid,
            nowIso,
            nowIso
          )
        );
      }

      if (batchStmts.length > 0) {
        await rawDb.batch(batchStmts);
      }
      return c.json({ upserted: batchStmts.length });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore importazione commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 6. Aggiornamento campi di regia 100% Admin sulla singola Commessa
  // -------------------------------------------------------------------------
  app.post('/commesse/update', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const code = clampStr(String(body.commessaCode || '').toUpperCase(), 80);
    const statoPortale = String(
      body.statoPortale || 'da_pianificare'
    ) as CommessaStatoPortale;
    const colorId = String(body.colorId || 'peacock');
    const noteAdmin = clampStr(body.noteAdmin, 2000);

    if (!code || !COMMESSA_STATI_PORTALE.includes(statoPortale)) {
      return c.json(
        { error: 'Codice commessa o stato portale non valido.' },
        400
      );
    }
    const safeColor = (TASK_COLOR_IDS as readonly string[]).includes(colorId)
      ? colorId
      : 'peacock';

    try {
      await ctx.pool.query(
        `UPDATE site_commesse
         SET stato_portale = $2, color_id = $3, note_admin = $4, updated_at = NOW()
         WHERE commessa_code = $1`,
        [code, statoPortale, safeColor, noteAdmin]
      );
      return c.json({ ok: true });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Errore salvataggio commessa.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 7. Fascicolo Dettaglio Commessa (ore per tecnico, ore mensili, lavorazioni,
  //    cronologia uscite, materiali e foto Drive)
  // -------------------------------------------------------------------------
  app.get('/commesse/:code/detail', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;
    const { pool, directory } = ctx;

    const code = decodeURIComponent(c.req.param('code') || '')
      .trim()
      .toUpperCase();
    if (!code) {
      return c.json({ error: 'Codice commessa mancante.' }, 400);
    }

    try {
      const [commRes, woRes, tasksRes, asgRes, matRes, photoRes] =
        await Promise.all([
          pool.query(
            `SELECT
               c.*,
               o.descrizione AS odl_descrizione,
               o.tipo AS odl_tipo,
               o.settore_business AS odl_settore_business,
               o.tipologia_tecnica AS odl_tipologia_tecnica
             FROM site_commesse c
             LEFT JOIN site_odl o ON o.odl_code = c.odl_code
             WHERE c.commessa_code = $1
             LIMIT 1`,
            [code]
          ),
          pool.query(
            `SELECT * FROM site_work_orders WHERE UPPER(TRIM(commessa_code)) = $1 ORDER BY created_at DESC`,
            [code]
          ),
          pool.query(
            `SELECT * FROM site_tasks WHERE UPPER(TRIM(commessa)) = $1 ORDER BY inizio_ms DESC`,
            [code]
          ),
          pool.query(
            `SELECT * FROM site_assignments WHERE UPPER(TRIM(commessa)) = $1 AND stato <> 'Annullato' ORDER BY inizio_ms DESC`,
            [code]
          ),
          pool.query(
            `SELECT * FROM site_used_materials WHERE UPPER(TRIM(commessa)) = $1 ORDER BY created_at DESC`,
            [code]
          ),
          pool.query(
            `SELECT * FROM site_intervention_photos WHERE UPPER(TRIM(commessa)) = $1 ORDER BY created_at DESC`,
            [code]
          ),
        ]);

      const tasksList = tasksRes.rows.map(mapTaskRow);
      const asgList = asgRes.rows.map(mapAssignmentRow);
      const matList = matRes.rows.map(mapUsedMaterialRow);
      const photoList = photoRes.rows.map(mapInterventionPhotoRow);
      const rawWorkOrders = woRes.rows.map(mapWorkOrderRow);

      const techMap = new Map<
        string,
        {
          technicianKey: string;
          technicianName: string;
          technicianEmail: string;
          taskIds: Set<string>;
          oreTotali: number;
        }
      >();
      const monthMap = new Map<
        string,
        { taskIds: Set<string>; oreUomo: number }
      >();
      const woAggMap = new Map<
        string,
        { taskIds: Set<string>; techs: Set<string>; oreUomo: number }
      >();
      const taskWoByTaskId = new Map<string, string>();
      for (const t of tasksList) {
        if (t.workOrderId) taskWoByTaskId.set(t.taskId, t.workOrderId);
      }

      let oreUomoTotali = 0;
      for (const a of asgList) {
        const hours =
          a.fineMs > a.inizioMs ? (a.fineMs - a.inizioMs) / 3_600_000 : 0;
        oreUomoTotali += hours;

        const canon =
          canonicalTechnicianKey(a.technicianEmail, directory) ||
          a.technicianEmail.toLowerCase();
        const staff = findStaffMemberByAnyEmail(a.technicianEmail, directory);
        const displayName = staff
          ? `${staff.nome} ${staff.cognome}`.trim()
          : a.technicianName || a.technicianEmail;

        let tEntry = techMap.get(canon);
        if (!tEntry) {
          tEntry = {
            technicianKey: canon,
            technicianName: displayName,
            technicianEmail: staff?.email || a.technicianEmail,
            taskIds: new Set(),
            oreTotali: 0,
          };
          techMap.set(canon, tEntry);
        }
        tEntry.taskIds.add(a.taskId);
        tEntry.oreTotali += hours;

        const d = new Date(a.inizioMs);
        if (!Number.isNaN(d.getTime())) {
          const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
            2,
            '0'
          )}`;
          const mEntry = monthMap.get(mk) || {
            taskIds: new Set(),
            oreUomo: 0,
          };
          mEntry.taskIds.add(a.taskId);
          mEntry.oreUomo += hours;
          monthMap.set(mk, mEntry);
        }

        const woId = taskWoByTaskId.get(a.taskId);
        if (woId) {
          const wEntry = woAggMap.get(woId) || {
            taskIds: new Set(),
            techs: new Set(),
            oreUomo: 0,
          };
          wEntry.taskIds.add(a.taskId);
          wEntry.techs.add(canon);
          wEntry.oreUomo += hours;
          woAggMap.set(woId, wEntry);
        }
      }

      const workOrders = rawWorkOrders.map((wo) => {
        const agg = woAggMap.get(wo.workOrderId);
        return {
          ...wo,
          usciteCount: agg ? agg.taskIds.size : 0,
          personeUniche: agg ? agg.techs.size : 0,
          oreUomo: agg ? Math.round(agg.oreUomo * 100) / 100 : 0,
        };
      });

      const baseCommessa = commRes.rows[0]
        ? mapCommessaRow(commRes.rows[0])
        : {
          commessaCode: code,
          odlCode: '',
          descrizione: '',
          garaAppalto: '',
          ragioneSociale: '',
          statoErp: 'Rilasciata',
          assistenteNome: '',
          dataInizio: '',
          erpRowHash: '',
          statoPortale: 'in_corso' as CommessaStatoPortale,
          colorId: 'peacock' as TaskColorId,
          noteAdmin: '',
        };

      const commessaSummary = {
        ...baseCommessa,
        usciteTotali: tasksList.length,
        usciteCompletate: tasksList.filter(
          (t) => t.statoPrevalente === 'Completato'
        ).length,
        personeUniche: techMap.size,
        oreUomoTotali: Math.round(oreUomoTotali * 100) / 100,
        lavorazioniTotali: workOrders.length,
        lavorazioniAperte: workOrders.filter((w) => w.statoAdmin !== 'chiusa')
          .length,
        materialiRigheCount: matList.length,
        fotoCount: photoList.length,
        ultimaUscitaMs: tasksList.length > 0 ? tasksList[0].inizioMs : null,
      };

      const techBreakdown = Array.from(techMap.values())
        .map((t) => ({
          technicianKey: t.technicianKey,
          technicianName: t.technicianName,
          technicianEmail: t.technicianEmail,
          usciteCount: t.taskIds.size,
          oreTotali: Math.round(t.oreTotali * 100) / 100,
        }))
        .sort((a, b) => b.oreTotali - a.oreTotali);

      const monthlyHours = Array.from(monthMap.entries())
        .map(([monthKey, v]) => ({
          monthKey,
          usciteCount: v.taskIds.size,
          oreUomo: Math.round(v.oreUomo * 100) / 100,
        }))
        .sort((a, b) => b.monthKey.localeCompare(a.monthKey));

      return c.json({
        commessa: commessaSummary,
        workOrders,
        techBreakdown,
        monthlyHours,
        tasks: tasksList,
        assignments: asgList,
        usedMaterials: matList,
        photos: photoList,
      });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore apertura fascicolo commessa.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 8. Ordini di Lavoro (ODL) — Lista consolidata + Import XLSX Delta
  // -------------------------------------------------------------------------
  app.get('/odl', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    try {
      const r = await ctx.pool.query(`
        WITH comm_stats AS (
          SELECT
            odl_code,
            COUNT(*) AS commesse_totali,
            SUM(CASE WHEN stato_erp = 'Rilasciata' THEN 1 ELSE 0 END) AS commesse_rilasciate
          FROM site_commesse
          WHERE odl_code <> ''
          GROUP BY odl_code
        ),
        task_by_odl AS (
          SELECT
            c.odl_code,
            COUNT(DISTINCT t.task_id) AS uscite_totali
          FROM site_tasks t
          INNER JOIN site_commesse c ON c.commessa_code = UPPER(TRIM(t.commessa))
          WHERE c.odl_code <> ''
          GROUP BY c.odl_code
        ),
        asg_by_odl AS (
          SELECT
            c.odl_code,
            COUNT(DISTINCT COALESCE(d.member_id, LOWER(TRIM(a.technician_email)))) AS persone_uniche,
            ROUND(SUM(CASE WHEN a.fine_ms > a.inizio_ms THEN (a.fine_ms - a.inizio_ms) / 3600000.0 ELSE 0 END), 2) AS ore_uomo_totali
          FROM site_assignments a
          INNER JOIN site_commesse c ON c.commessa_code = UPPER(TRIM(a.commessa))
          LEFT JOIN site_directory d
            ON LOWER(d.email) = LOWER(TRIM(a.technician_email))
            OR LOWER(d.secondary_email) = LOWER(TRIM(a.technician_email))
          WHERE a.stato <> 'Annullato' AND c.odl_code <> ''
          GROUP BY c.odl_code
        )
        SELECT
          o.*,
          COALESCE(cs.commesse_totali, 0) AS commesse_totali,
          COALESCE(cs.commesse_rilasciate, 0) AS commesse_rilasciate,
          COALESCE(tb.uscite_totali, 0) AS uscite_totali,
          COALESCE(ab.persone_uniche, 0) AS persone_uniche,
          COALESCE(ab.ore_uomo_totali, 0) AS ore_uomo_totali
        FROM site_odl o
        LEFT JOIN comm_stats cs ON cs.odl_code = o.odl_code
        LEFT JOIN task_by_odl tb ON tb.odl_code = o.odl_code
        LEFT JOIN asg_by_odl ab ON ab.odl_code = o.odl_code
        ORDER BY COALESCE(tb.uscite_totali, 0) DESC, o.data_inizio DESC, o.odl_code ASC
      `);
      return c.json({ items: r.rows.map(mapOdlSummaryRow) });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore caricamento Ordini di Lavoro.',
        },
        500
      );
    }
  });

  app.get('/odl/hashes', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    try {
      const r = await ctx.pool.query(
        `SELECT odl_code, erp_row_hash FROM site_odl`
      );
      const hashes: Record<string, string> = {};
      for (const row of r.rows) {
        hashes[String(row.odl_code || '')] = String(row.erp_row_hash || '');
      }
      return c.json({ hashes });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Errore lettura hash ODL.',
        },
        500
      );
    }
  });

  app.post('/odl/import-xlsx', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const rawDb = getRawD1Database();
    if (!rawDb) {
      return c.json({ error: 'Binding Cloudflare D1 non disponibile.' }, 500);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) {
      return c.json({ upserted: 0 });
    }
    if (items.length > 250) {
      return c.json({ error: 'Invia massimo 250 ODL per pacchetto.' }, 400);
    }

    const nowIso = new Date().toISOString();
    const stmt = rawDb.prepare(
      `INSERT INTO site_odl (
         odl_code, descrizione, tipo, stato_erp, gara_appalto, ragione_sociale,
         tipologia_tecnica, settore_business, data_inizio, erp_row_hash,
         last_xlsx_sync_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (odl_code) DO UPDATE SET
         descrizione = excluded.descrizione,
         tipo = excluded.tipo,
         stato_erp = excluded.stato_erp,
         gara_appalto = excluded.gara_appalto,
         ragione_sociale = excluded.ragione_sociale,
         tipologia_tecnica = excluded.tipologia_tecnica,
         settore_business = excluded.settore_business,
         data_inizio = excluded.data_inizio,
         erp_row_hash = excluded.erp_row_hash,
         last_xlsx_sync_at = excluded.last_xlsx_sync_at,
         updated_at = excluded.updated_at`
    );

    try {
      const batchStmts: D1PreparedStatement[] = [];
      for (const item of items) {
        const raw = (item || {}) as Record<string, unknown>;
        const code = clampStr(String(raw.odlCode || '').toUpperCase(), 80);
        if (!code) continue;
        batchStmts.push(
          stmt.bind(
            code,
            clampStr(raw.descrizione, 300),
            clampStr(raw.tipo, 40),
            clampStr(raw.statoErp, 40),
            clampStr(raw.garaAppalto, 80),
            clampStr(raw.ragioneSociale, 200),
            clampStr(raw.tipologiaTecnica, 120),
            clampStr(raw.settoreBusiness, 80),
            clampStr(raw.dataInizio, 30),
            clampStr(raw.erpRowHash, 120),
            nowIso,
            nowIso,
            nowIso
          )
        );
      }

      if (batchStmts.length > 0) {
        await rawDb.batch(batchStmts);
      }
      return c.json({ upserted: batchStmts.length });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Errore importazione ODL.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 9. Lavorazioni interne (per commesse cumulative/annuali, 100% Admin)
  // -------------------------------------------------------------------------
  app.get('/work-orders', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const commessaCode = (c.req.query('commessaCode') || '')
      .trim()
      .toUpperCase();
    try {
      const r = commessaCode
        ? await ctx.pool.query(
          `SELECT * FROM site_work_orders WHERE UPPER(TRIM(commessa_code)) = $1 ORDER BY created_at DESC`,
          [commessaCode]
        )
        : await ctx.pool.query(
          `SELECT * FROM site_work_orders ORDER BY created_at DESC LIMIT 200`
        );
      return c.json({ items: r.rows.map(mapWorkOrderRow) });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore caricamento lavorazioni.',
        },
        500
      );
    }
  });

  app.post('/work-orders/upsert', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const existingId = clampStr(body.workOrderId, VALIDATION_LIMITS.ID_MAX_LEN);
    const commessaCode = clampStr(
      String(body.commessaCode || '').toUpperCase(),
      80
    );
    const titolo = clampStr(body.titolo, 240);
    const riferimentoTk = clampStr(body.riferimentoTk, 80);
    const sitoSpecifico = clampStr(body.sitoSpecifico, 200);
    const statoAdmin = String(
      body.statoAdmin || 'da_pianificare'
    ) as CommessaStatoPortale;
    const noteAdmin = clampStr(body.noteAdmin, 2000);

    if (
      !commessaCode ||
      !titolo ||
      !COMMESSA_STATI_PORTALE.includes(statoAdmin)
    ) {
      return c.json(
        { error: 'Commessa, titolo lavorazione e stato sono obbligatori.' },
        400
      );
    }

    try {
      if (existingId) {
        await ctx.pool.query(
          `UPDATE site_work_orders
           SET riferimento_tk = $2, titolo = $3, sito_specifico = $4,
               stato_admin = $5, note_admin = $6, updated_at = NOW()
           WHERE work_order_id = $1`,
          [
            existingId,
            riferimentoTk,
            titolo,
            sitoSpecifico,
            statoAdmin,
            noteAdmin,
          ]
        );
        return c.json({ workOrderId: existingId });
      }

      const workOrderId = makeSafeId('wo');
      await ctx.pool.query(
        `INSERT INTO site_work_orders
           (work_order_id, commessa_code, riferimento_tk, titolo, sito_specifico,
            stato_admin, note_admin, created_by_uid, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())`,
        [
          workOrderId,
          commessaCode,
          riferimentoTk,
          titolo,
          sitoSpecifico,
          statoAdmin,
          noteAdmin,
          ctx.user.uid,
        ]
      );
      return c.json({ workOrderId });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore salvataggio lavorazione.',
        },
        500
      );
    }
  });

  app.post('/work-orders/delete', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const workOrderId = clampStr(
      body.workOrderId,
      VALIDATION_LIMITS.ID_MAX_LEN
    );
    if (!workOrderId) {
      return c.json({ error: 'workOrderId mancante.' }, 400);
    }

    try {
      await ctx.pool.query(
        `UPDATE site_tasks SET work_order_id = '' WHERE work_order_id = $1`,
        [workOrderId]
      );
      await ctx.pool.query(
        `DELETE FROM site_work_orders WHERE work_order_id = $1`,
        [workOrderId]
      );
      return c.json({ ok: true });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore eliminazione lavorazione.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 10. Catalogo Unico Cache-Friendly (1 sola lettura D1 per tutta la sessione!)
  //     Azzera le query D1 durante ricerca, filtri a cascata e cambio pagina.
  // -------------------------------------------------------------------------
  app.get('/commesse/catalog', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;
    const { pool } = ctx;

    try {
      const [odlRes, commRes, taskRes, asgRes, woRes, matRes, photoRes] =
        await Promise.all([
          pool.query(`SELECT * FROM site_odl ORDER BY data_inizio DESC, odl_code ASC`),
          pool.query(`SELECT * FROM site_commesse ORDER BY data_inizio DESC, commessa_code ASC`),
          pool.query(`
            SELECT
              UPPER(TRIM(commessa)) AS code,
              COUNT(*) AS uscite_totali,
              SUM(CASE WHEN stato_prevalente = 'Completato' THEN 1 ELSE 0 END) AS uscite_completate,
              MAX(inizio_ms) AS ultima_uscita_ms
            FROM site_tasks
            WHERE TRIM(commessa) <> ''
            GROUP BY UPPER(TRIM(commessa))
          `),
          pool.query(`
            SELECT
              UPPER(TRIM(a.commessa)) AS code,
              COALESCE(d.member_id, LOWER(TRIM(a.technician_email))) AS tech_key,
              SUM(CASE WHEN a.fine_ms > a.inizio_ms THEN (a.fine_ms - a.inizio_ms) / 3600000.0 ELSE 0 END) AS ore_uomo
            FROM site_assignments a
            LEFT JOIN site_directory d
              ON LOWER(d.email) = LOWER(TRIM(a.technician_email))
              OR LOWER(d.secondary_email) = LOWER(TRIM(a.technician_email))
            WHERE a.stato <> 'Annullato' AND TRIM(a.commessa) <> ''
            GROUP BY UPPER(TRIM(a.commessa)), COALESCE(d.member_id, LOWER(TRIM(a.technician_email)))
          `),
          pool.query(`
            SELECT
              UPPER(TRIM(commessa_code)) AS code,
              COUNT(*) AS wo_totali,
              SUM(CASE WHEN stato_admin <> 'chiusa' THEN 1 ELSE 0 END) AS wo_aperte
            FROM site_work_orders
            GROUP BY UPPER(TRIM(commessa_code))
          `),
          pool.query(`
            SELECT UPPER(TRIM(commessa)) AS code, COUNT(*) AS mat_count
            FROM site_used_materials
            WHERE TRIM(commessa) <> ''
            GROUP BY UPPER(TRIM(commessa))
          `),
          pool.query(`
            SELECT UPPER(TRIM(commessa)) AS code, COUNT(*) AS photo_count
            FROM site_intervention_photos
            WHERE TRIM(commessa) <> ''
            GROUP BY UPPER(TRIM(commessa))
          `),
        ]);

      const odlByCode = new Map<string, ReturnType<typeof mapOdlSummaryRow>>();
      for (const row of odlRes.rows) {
        const mapped = mapOdlSummaryRow(row);
        odlByCode.set(mapped.odlCode, mapped);
      }

      const taskMap = new Map<
        string,
        { usciteTotali: number; usciteCompletate: number; ultimaUscitaMs: number | null }
      >();
      for (const r of taskRes.rows) {
        taskMap.set(String(r.code || ''), {
          usciteTotali: Number(r.uscite_totali || 0),
          usciteCompletate: Number(r.uscite_completate || 0),
          ultimaUscitaMs:
            r.ultima_uscita_ms !== null && r.ultima_uscita_ms !== undefined
              ? Number(r.ultima_uscita_ms)
              : null,
        });
      }

      const asgByComm = new Map<string, { techs: Set<string>; ore: number }>();
      for (const r of asgRes.rows) {
        const code = String(r.code || '');
        const tk = String(r.tech_key || '');
        const ore = Number(r.ore_uomo || 0);
        let entry = asgByComm.get(code);
        if (!entry) {
          entry = { techs: new Set(), ore: 0 };
          asgByComm.set(code, entry);
        }
        if (tk) entry.techs.add(tk);
        entry.ore += ore;
      }

      const woMap = new Map<string, { totali: number; aperte: number }>();
      for (const r of woRes.rows) {
        woMap.set(String(r.code || ''), {
          totali: Number(r.wo_totali || 0),
          aperte: Number(r.wo_aperte || 0),
        });
      }

      const matMap = new Map<string, number>();
      for (const r of matRes.rows) {
        matMap.set(String(r.code || ''), Number(r.mat_count || 0));
      }

      const photoMap = new Map<string, number>();
      for (const r of photoRes.rows) {
        photoMap.set(String(r.code || ''), Number(r.photo_count || 0));
      }

      const odlTechSets = new Map<string, Set<string>>();
      const commesse = commRes.rows.map((row) => {
        const odlCode = String(row.odl_code || '');
        const odl = odlCode ? odlByCode.get(odlCode) : undefined;
        const enrichedRow: Record<string, unknown> = {
          ...row,
          odl_descrizione: odl?.descrizione ?? '',
          odl_tipo: odl?.tipo ?? '',
          odl_settore_business: odl?.settoreBusiness ?? '',
          odl_tipologia_tecnica: odl?.tipologiaTecnica ?? '',
          odl_color_id: odl?.colorId ?? '',
          odl_stato_portale: odl?.statoPortale ?? '',
        };
        const base = mapCommessaRow(enrichedRow);
        const t = taskMap.get(base.commessaCode);
        const a = asgByComm.get(base.commessaCode);
        const w = woMap.get(base.commessaCode);

        const summary = {
          ...base,
          usciteTotali: t?.usciteTotali || 0,
          usciteCompletate: t?.usciteCompletate || 0,
          ultimaUscitaMs: t?.ultimaUscitaMs ?? null,
          personeUniche: a ? a.techs.size : 0,
          oreUomoTotali: a ? Math.round(a.ore * 100) / 100 : 0,
          lavorazioniTotali: w?.totali || 0,
          lavorazioniAperte: w?.aperte || 0,
          materialiRigheCount: matMap.get(base.commessaCode) || 0,
          fotoCount: photoMap.get(base.commessaCode) || 0,
        };

        if (odl) {
          odl.commesseTotali += 1;
          if (base.statoErp === 'Rilasciata') {
            odl.commesseRilasciate += 1;
          }
          odl.usciteTotali += summary.usciteTotali;
          odl.oreUomoTotali =
            Math.round((odl.oreUomoTotali + summary.oreUomoTotali) * 100) / 100;
          if (a && a.techs.size > 0) {
            let set = odlTechSets.get(odl.odlCode);
            if (!set) {
              set = new Set();
              odlTechSets.set(odl.odlCode, set);
            }
            for (const tk of a.techs) set.add(tk);
          }
        }

        return summary;
      });

      const odlList = Array.from(odlByCode.values())
        .map((o) => ({
          ...o,
          personeUniche: odlTechSets.get(o.odlCode)?.size || 0,
        }))
        .sort(
          (a, b) =>
            b.usciteTotali - a.usciteTotali ||
            b.dataInizio.localeCompare(a.dataInizio) ||
            a.odlCode.localeCompare(b.odlCode)
        );

      commesse.sort(
        (a, b) =>
          (b.ultimaUscitaMs || 0) - (a.ultimaUscitaMs || 0) ||
          b.dataInizio.localeCompare(a.dataInizio) ||
          a.commessaCode.localeCompare(b.commessaCode)
      );

      return c.json({
        commesse,
        odl: odlList,
        fetchedAtMs: Date.now(),
      });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore caricamento catalogo commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 11. Aggiornamento massivo Commesse (Colore e/o Stato Portale / Chiusura)
  // -------------------------------------------------------------------------
  app.post('/commesse/bulk-update', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const rawDb = getRawD1Database();
    if (!rawDb) {
      return c.json({ error: 'Binding Cloudflare D1 non disponibile.' }, 500);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const rawCodes = Array.isArray(body.commessaCodes)
      ? body.commessaCodes
      : [];
    const codes = Array.from(
      new Set(
        rawCodes
          .map((v) => clampStr(String(v || '').toUpperCase(), 80))
          .filter(Boolean)
      )
    );
    if (codes.length === 0) {
      return c.json({ error: 'Nessuna commessa selezionata.' }, 400);
    }

    const statoPortale =
      typeof body.statoPortale === 'string' &&
        COMMESSA_STATI_PORTALE.includes(
          body.statoPortale as CommessaStatoPortale
        )
        ? (body.statoPortale as CommessaStatoPortale)
        : undefined;

    const colorId =
      typeof body.colorId === 'string' &&
        (TASK_COLOR_IDS as readonly string[]).includes(body.colorId)
        ? (body.colorId as TaskColorId)
        : undefined;

    if (!statoPortale && !colorId) {
      return c.json(
        { error: 'Specifica almeno uno stato o un colore da applicare.' },
        400
      );
    }

    const nowIso = new Date().toISOString();
    const setParts: string[] = ['updated_at = ?'];
    const baseValues: unknown[] = [nowIso];
    if (statoPortale) {
      setParts.push('stato_portale = ?');
      baseValues.push(statoPortale);
    }
    if (colorId) {
      setParts.push('color_id = ?');
      baseValues.push(colorId);
    }

    try {
      const CHUNK = 40;
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < codes.length; i += CHUNK) {
        const slice = codes.slice(i, i + CHUNK);
        const ph = slice.map(() => '?').join(', ');
        stmts.push(
          rawDb
            .prepare(
              `UPDATE site_commesse SET ${setParts.join(', ')} WHERE commessa_code IN (${ph})`
            )
            .bind(...baseValues, ...slice)
        );
      }
      await rawDb.batch(stmts);
      return c.json({ updated: codes.length });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore aggiornamento massivo commesse.',
        },
        500
      );
    }
  });

  // -------------------------------------------------------------------------
  // 12. Aggiornamento massivo Ordini di Lavoro (Colore / Chiusura)
  //     con propagazione automatica a tutte le commesse dell'OL!
  // -------------------------------------------------------------------------
  app.post('/odl/bulk-update', async (c) => {
    const ctx = await requireAdminContext(c);
    if (!ctx.ok) return ctx.response;

    const rawDb = getRawD1Database();
    if (!rawDb) {
      return c.json({ error: 'Binding Cloudflare D1 non disponibile.' }, 500);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const rawCodes = Array.isArray(body.odlCodes) ? body.odlCodes : [];
    const codes = Array.from(
      new Set(
        rawCodes
          .map((v) => clampStr(String(v || '').toUpperCase(), 80))
          .filter(Boolean)
      )
    );
    if (codes.length === 0) {
      return c.json({ error: 'Nessun Ordine di Lavoro selezionato.' }, 400);
    }

    const statoPortale =
      typeof body.statoPortale === 'string' &&
        COMMESSA_STATI_PORTALE.includes(
          body.statoPortale as CommessaStatoPortale
        )
        ? (body.statoPortale as CommessaStatoPortale)
        : undefined;

    const colorId =
      typeof body.colorId === 'string' &&
        (TASK_COLOR_IDS as readonly string[]).includes(body.colorId)
        ? (body.colorId as TaskColorId)
        : undefined;

    const propagateToCommesse = body.propagateToCommesse !== false;

    if (!statoPortale && !colorId) {
      return c.json(
        { error: 'Specifica almeno uno stato o un colore da applicare.' },
        400
      );
    }

    const nowIso = new Date().toISOString();
    const setParts: string[] = ['updated_at = ?'];
    const baseValues: unknown[] = [nowIso];
    if (statoPortale) {
      setParts.push('stato_portale = ?');
      baseValues.push(statoPortale);
    }
    if (colorId) {
      setParts.push('color_id = ?');
      baseValues.push(colorId);
    }

    try {
      const CHUNK = 40;
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < codes.length; i += CHUNK) {
        const slice = codes.slice(i, i + CHUNK);
        const ph = slice.map(() => '?').join(', ');
        stmts.push(
          rawDb
            .prepare(
              `UPDATE site_odl SET ${setParts.join(', ')} WHERE odl_code IN (${ph})`
            )
            .bind(...baseValues, ...slice)
        );
        if (propagateToCommesse) {
          stmts.push(
            rawDb
              .prepare(
                `UPDATE site_commesse SET ${setParts.join(', ')} WHERE odl_code IN (${ph})`
              )
              .bind(...baseValues, ...slice)
          );
        }
      }
      await rawDb.batch(stmts);
      return c.json({ updatedOdl: codes.length, propagated: propagateToCommesse });
    } catch (err: unknown) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Errore aggiornamento massivo ODL.',
        },
        500
      );
    }
  });

  return app;
}
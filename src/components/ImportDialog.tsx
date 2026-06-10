import { useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import * as repo from "../lib/repo";
import { MARKET_LIST, marketLabel, type Market } from "../lib/repo";
import {
  mapRows,
  unmappedRequired,
  ALL_FIELDS,
  REQUIRED_FIELDS,
  type CanonField,
  type ColumnMap,
  type DateFormat,
  type MapOptions,
} from "../lib/csv";

const FIELD_LABEL: Record<CanonField, string> = {
  date: "Trade date",
  symbol: "Symbol",
  market: "Market / exchange",
  side: "Side (buy/sell)",
  quantity: "Quantity",
  price: "Price",
  fee: "Fee",
};

// Header-name heuristics for auto-mapping common broker exports.
const GUESS: Record<CanonField, RegExp> = {
  date: /\b(date|traded|executed|trade\s*time|settle)/i,
  symbol: /\b(symbol|ticker|code|instrument|stock|security)/i,
  market: /\b(market|exchange|mic|venue)/i,
  side: /\b(side|action|b\/s|buy\/sell|transaction\s*type|type)/i,
  quantity: /\b(qty|quantity|shares|units|volume|filled)/i,
  price: /\b(price|rate|fill\s*price|avg\s*price|unit\s*price)/i,
  fee: /\b(fee|brokerage|commission|charge)/i,
};

const DATE_FORMATS: { value: DateFormat; label: string }[] = [
  { value: "DMY", label: "DD/MM/YYYY" },
  { value: "MDY", label: "MM/DD/YYYY" },
  { value: "YMD", label: "YYYY/MM/DD" },
  { value: "ISO", label: "ISO-8601 (auto)" },
];

interface Report {
  imported: number;
  skipped: number;
  invalid: { row: number; message: string }[];
  failed: string[];
  cloudFailed: number;
}

export function ImportDialog({
  portfolioId,
  onClose,
  onDone,
}: {
  portfolioId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [map, setMap] = useState<ColumnMap>({});
  const [dateFormat, setDateFormat] = useState<DateFormat>("DMY");
  const [defaultMarket, setDefaultMarket] = useState<Market>("ASX");
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  function onFile(file: File) {
    setParseError(null);
    setReport(null);
    setFileName(file.name);
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: "greedy",
      transformHeader: (h) => h.replace(/^﻿/, "").trim(), // strip a UTF-8 BOM
      complete: (res) => {
        const fields = (res.meta.fields ?? []).filter(Boolean);
        const dataRows = res.data.filter((r) => Object.values(r).some((v) => String(v).trim() !== ""));
        if (fields.length === 0) {
          setParseError("No columns found — make sure the file has a header row.");
          setHeaders([]);
          setRows([]);
          return;
        }
        if (dataRows.length === 0) setParseError("No data rows found below the header.");
        setHeaders(fields);
        setRows(dataRows);
        // auto-guess: first header matching each field's heuristic
        const guess: ColumnMap = {};
        for (const f of ALL_FIELDS) {
          const hit = fields.find((h) => GUESS[f].test(h));
          if (hit) guess[f] = hit;
        }
        setMap(guess);
        // sniff the date format from actual DATA values (not header names)
        const looksIso = dataRows
          .slice(0, 20)
          .some((r) => Object.values(r).some((v) => /^\d{4}-\d{2}-\d{2}/.test(String(v).trim())));
        if (looksIso) setDateFormat("ISO");
      },
      error: (err) => setParseError(err.message),
    });
  }

  const opts: MapOptions = { dateFormat, defaultMarket, portfolioId };
  const missing = unmappedRequired(map);
  const ready = headers.length > 0 && missing.length === 0;

  // Map the FULL file (memoized) so the gate/label/counts reflect every row, not
  // just a sample; the visual table below still shows only the first few.
  const preview = useMemo(() => {
    if (!ready) return null;
    return mapRows(rows, map, opts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, map, dateFormat, defaultMarket, ready]);

  async function doImport() {
    setImporting(true);
    try {
      const { trades, errors } = mapRows(rows, map, opts);
      const res = await repo.importParsedTrades(portfolioId, trades);
      setReport({
        imported: res.imported,
        skipped: res.skipped,
        invalid: errors,
        failed: res.errors.map((e) => e.message),
        cloudFailed: res.cloudFailed,
      });
      onDone();
    } catch (e) {
      setParseError(String(e));
    } finally {
      setImporting(false);
    }
  }

  function setField(field: CanonField, header: string) {
    setMap((m) => ({ ...m, [field]: header || undefined }));
  }

  return (
    <div className="scrim modal-scrim" onClick={onClose}>
      <div className="modal" style={{ width: 640 }} onClick={(e) => e.stopPropagation()}>
        <h3>Import trades from CSV</h3>

        {/* file picker */}
        <div className="row" style={{ marginBottom: 12 }}>
          <button className="btn" onClick={() => fileInput.current?.click()}>
            {fileName ? "Choose another file" : "Choose CSV file"}
          </button>
          {fileName && (
            <span className="note-dim">
              {fileName} · {rows.length} rows
            </span>
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
              e.target.value = "";
            }}
          />
        </div>

        {parseError && <div className="err">{parseError}</div>}

        {report ? (
          <div className="share-sec">
            <div className="import-stat ok">✓ Imported {report.imported} trade{report.imported === 1 ? "" : "s"}</div>
            {report.skipped > 0 && (
              <div className="import-stat">↺ Skipped {report.skipped} duplicate{report.skipped === 1 ? "" : "s"} (already imported)</div>
            )}
            {report.invalid.length > 0 && (
              <div className="import-stat warn">
                ⚠ {report.invalid.length} row{report.invalid.length === 1 ? "" : "s"} couldn't be read
                <div className="import-errs">
                  {report.invalid.slice(0, 6).map((e) => (
                    <div key={e.row}>row {e.row}: {e.message}</div>
                  ))}
                  {report.invalid.length > 6 && <div>…and {report.invalid.length - 6} more</div>}
                </div>
              </div>
            )}
            {report.failed.length > 0 && (
              <div className="import-stat warn">⚠ {report.failed.length} failed to save</div>
            )}
            {report.cloudFailed > 0 && (
              <div className="import-stat warn">
                ☁ {report.cloudFailed} position{report.cloudFailed === 1 ? "" : "s"} saved locally but not yet
                synced — they're protected and will retry automatically on the next sync.
              </div>
            )}
            <div className="row-actions">
              <button className="btn primary" onClick={onClose}>Done</button>
            </div>
          </div>
        ) : headers.length > 0 ? (
          <>
            {/* mapping */}
            <div className="share-label">Map your columns</div>
            <div className="map-grid">
              {ALL_FIELDS.map((f) => (
                <div className="map-row" key={f}>
                  <label>
                    {FIELD_LABEL[f]}
                    {REQUIRED_FIELDS.includes(f) && <span className="req">*</span>}
                  </label>
                  <select value={map[f] ?? ""} onChange={(e) => setField(f, e.target.value)}>
                    <option value="">— none —</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="grid2" style={{ marginTop: 6 }}>
              <div className="field">
                <label>Date format</label>
                <select value={dateFormat} onChange={(e) => setDateFormat(e.target.value as DateFormat)}>
                  {DATE_FORMATS.map((d) => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Default market {map.market ? "(when blank/unknown)" : "(no market column)"}</label>
                <select value={defaultMarket} onChange={(e) => setDefaultMarket(e.target.value as Market)}>
                  {MARKET_LIST.map((m) => (
                    <option key={m} value={m}>{marketLabel(m)}</option>
                  ))}
                </select>
              </div>
            </div>

            {!ready && (
              <div className="note-dim" style={{ marginTop: 6 }}>
                Map the required fields (*): {missing.map((f) => FIELD_LABEL[f]).join(", ")}
              </div>
            )}

            {/* preview */}
            {preview && (
              <div style={{ marginTop: 12 }}>
                <div className="share-label">
                  {preview.trades.length} valid
                  {preview.errors.length > 0 ? `, ${preview.errors.length} skipped` : ""} of {rows.length} rows
                  <span className="note-dim"> · showing first 8</span>
                </div>
                <div className="preview">
                  <div className="preview-row head">
                    <span>Symbol</span><span>Mkt</span><span>Side</span><span className="r">Qty</span><span className="r">Price</span><span>Date</span>
                  </div>
                  {preview.trades.slice(0, 8).map((t, i) => (
                    <div className="preview-row" key={i}>
                      <span>{t.symbol}</span>
                      <span>{marketLabel(t.market)}</span>
                      <span className={t.side === "buy" ? "side-buy" : "side-sell"}>{t.side}</span>
                      <span className="r">{t.quantity}</span>
                      <span className="r">{t.price}</span>
                      <span>{t.executedAt.slice(0, 10)}</span>
                    </div>
                  ))}
                  {preview.trades.length === 0 && (
                    <div className="note-dim" style={{ padding: 8 }}>
                      No rows map cleanly yet — check the column mapping and date format.
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="row-actions">
              <button className="btn ghost" onClick={onClose} disabled={importing}>Cancel</button>
              <button
                className="btn primary"
                onClick={doImport}
                disabled={!ready || importing || (preview?.trades.length ?? 0) === 0}
              >
                {importing
                  ? "Importing…"
                  : `Import ${preview?.trades.length ?? 0} trade${(preview?.trades.length ?? 0) === 1 ? "" : "s"}`}
              </button>
            </div>
          </>
        ) : (
          <div className="note-dim" style={{ padding: "8px 0 4px" }}>
            Choose a CSV exported from your broker. The first row should be column headers
            (e.g. Date, Symbol, Side, Quantity, Price). You'll map them on the next step.
          </div>
        )}
      </div>
    </div>
  );
}

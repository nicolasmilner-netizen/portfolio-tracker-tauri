import type { EnrichedPosition } from "../lib/repo";
import { Rail } from "./Rail";

export function RailYard({
  rows,
  selectedId,
  onSelect,
  filter,
  onAdd,
}: {
  rows: EnrichedPosition[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  filter: string;
  onAdd: () => void;
}) {
  const f = filter.trim().toUpperCase();
  const shown = (f ? rows.filter((r) => r.instrument.symbol.toUpperCase().includes(f)) : rows)
    .slice()
    // open positions first, then closed
    .sort((a, b) => (a.position.status === b.position.status ? 0 : a.position.status === "open" ? -1 : 1));

  if (rows.length === 0) {
    return (
      <div className="empty">
        <p>
          <b>No open positions in this portfolio.</b>
        </p>
        <p className="muted">Add a trade to lay down your first rail.</p>
        <button className="btn primary" style={{ marginTop: 12 }} onClick={onAdd}>
          + Add trade
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="yard-head">
        <div>Symbol</div>
        <div className="c">stop</div>
        <div className="c">← stop · price · target →</div>
        <div className="r">target</div>
        <div className="r">value · P&amp;L</div>
      </div>
      {shown.map((r) => (
        <Rail
          key={r.position.id}
          row={r}
          selected={r.position.id === selectedId}
          onSelect={() => onSelect(r.position.id)}
        />
      ))}
      {shown.length === 0 && (
        <div className="empty" style={{ padding: "30px" }}>
          <p className="muted">No positions match “{filter}”.</p>
        </div>
      )}
    </div>
  );
}

import { useMemo } from "react";
import { makeCards } from "../lib/cards";
import type { Operation } from "../lib/learning";
import { operationSymbol, operationWord } from "../lib/practice-display";

type GridProps = {
  operation: Operation;
  selected: Set<string>;
  onChange: (selection: Set<string>) => void;
};

export function FactGrid({ operation, selected, onChange }: GridProps) {
  const { cards, ids, rows, columns } = useMemo(() => {
    const cards = makeCards(operation);
    const axes = (key: "a" | "b") => [...new Set(cards.map(card => card[key]))]
      .map(value => ({ value, ids: cards.filter(card => card[key] === value).map(card => card.id) }));
    return { cards, ids: new Set(cards.map(card => card.id)), rows: axes("b"), columns: axes("a") };
  }, [operation]);
  const toggle = (ids: string[]) => {
    const next = new Set(selected);
    const remove = ids.every(id => next.has(id));
    for (const id of ids) {
      if (remove) next.delete(id);
      else next.add(id);
    }
    onChange(next);
  };
  const heading = (number: number, ids: string[], axis: "First" | "Second") => {
    const count = ids.filter(id => selected.has(id)).length;
    return <button type="button" aria-label={`${axis} number ${number}`}
      aria-pressed={count === ids.length ? true : count === 0 ? false : "mixed"}
      onClick={() => toggle(ids)}>{number}</button>;
  };
  const table = columns.find(column => selected.size === column.ids.length && column.ids.every(id => selected.has(id)));
  return <section className="fact-picker" aria-labelledby="fact-picker-title">
    <div className="picker-heading">
      <h2 id="fact-picker-title">Choose facts <span>{selected.size} of {cards.length}</span></h2>
      <div className="picker-actions">
        {operation === "mul" && <select aria-label="Practice one times table" value={table?.value ?? ""}
          onChange={event => {
            const group = columns.find(column => column.value === Number(event.target.value));
            if (group) onChange(new Set(group.ids));
          }}>
          <option value="" disabled>One table…</option>
          {columns.map(column => <option key={column.value} value={column.value}>{column.value} times table</option>)}
        </select>}
        <button className="text-button" onClick={() => onChange(new Set(ids))}>Select all</button>
        <button className="text-button" onClick={() => onChange(new Set())}>Clear all</button>
      </div>
    </div>
    <p className="picker-help" id="picker-help">Top numbers come first. Tap a number to select a row or column.<span> Swipe for more columns.</span></p>
    <div className="picker-window" tabIndex={0} role="region" aria-label="Choose individual facts" aria-describedby="picker-help">
      <table className="picker-grid">
        <thead><tr><th aria-label="Operation">{operationSymbol(operation)}</th>
          {columns.map(column => <th key={column.value} scope="col">{heading(column.value, column.ids, "First")}</th>)}
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.value}>
          <th scope="row">{heading(row.value, row.ids, "Second")}</th>
          {columns.map(column => {
            const id = `${operation}-${column.value}-${row.value}`;
            const name = `${column.value} ${operationWord(operation)} ${row.value}`;
            return <td key={id}>{ids.has(id) && <label title={name}>
              <input type="checkbox" aria-label={name} checked={selected.has(id)} onChange={() => toggle([id])}/>
              <span aria-hidden="true">✓</span>
            </label>}</td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

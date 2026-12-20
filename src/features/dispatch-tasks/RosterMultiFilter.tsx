import styles from './DutyRosterBoard.module.css';

export function RosterMultiFilter({ label, options, selected, onChange }: {
  label: string;
  options: { id: string; name: string }[];
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  return <details className={styles.multiFilter}>
    <summary>{label} · {selected.length || 'Tất cả'}</summary>
    <div>
      <button type="button" onClick={() => onChange([])}>Chọn tất cả</button>
      {options.map(({ id, name }) => <label key={id}>
        <input type="checkbox" checked={selected.includes(id)} onChange={(event) => onChange(event.target.checked ? [...selected, id] : selected.filter((value) => value !== id))} />
        {name}
      </label>)}
    </div>
  </details>;
}

import { useEffect, useId, useRef, useState } from 'react';
export type Option = [value: string, label: string];
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export function Dropdown({ label, options, value, onChange, disabled, custom }: { label: string; options: Option[]; value: string; onChange: (v: string) => void; disabled?: boolean; custom?: boolean }) {
  const [open, setOpen] = useState(false), [search, setSearch] = useState(''), [active, setActive] = useState(0);
  const id = useId(), root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
    const [limit, setLimit] = useState(100);
  const found = options.filter(o => plain(o[1]).includes(plain(search.trim()))).slice(0, limit);
  // Lets a shop in a very small town type its name.
  if (custom && search.trim() && !found.some(o => plain(o[1]) === plain(search.trim()))) found.push([search.trim(), `Përdor “${search.trim()}”`]);
  const pick = (v: string) => { onChange(v); setOpen(false); button.current?.focus(); };
  useEffect(() => { document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' }); }, [active, id]);
  useEffect(() => {
    const outside = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside); return () => document.removeEventListener('pointerdown', outside);
  }, []);
  return <div className={"drop" + (open ? " open" : "")} ref={root}><span id={id}>{label}</span>
    <button type="button" ref={button} className="trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={label} disabled={disabled} onClick={() => { setOpen(!open); setSearch(''); setActive(0); }}>
      {options.find(o => o[0] === value)?.[1] ?? (value || 'Zgjidhni')}</button>
    {open && <div className="panel"><input autoFocus role="combobox" aria-expanded="true" aria-controls={id + 'list'} aria-activedescendant={`${id}-${active}`} aria-label={'Kërko ' + label} placeholder="Shkruani për të kërkuar" value={search}
      onChange={e => { setSearch(e.target.value); setActive(0); }} onKeyDown={e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, Math.min(found.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)))); }
        if (e.key === 'Enter') { e.preventDefault(); if (found[active]) pick(found[active][0]); }
        if (e.key === 'Escape') pick(value);
        if (e.key === 'Tab') setOpen(false);
      }} />
      <ul role="listbox" id={id + 'list'} aria-label={label} onScroll={e => { const u = e.currentTarget; if (u.scrollTop + u.clientHeight >= u.scrollHeight - 80) setLimit(found.length + 100); }}>{found.map((o, i) => <li key={o[0]} id={`${id}-${i}`} role="option" aria-selected={o[0] === value} className={i === active ? 'active' : ''} onClick={() => pick(o[0])}>{o[1]}</li>)}</ul></div>}
  </div>;
}
export function usePlaces(country: string) {
  const [countries, setCountries] = useState<Option[]>([]), [cities, setCities] = useState<Option[]>([]);
  useEffect(() => { fetch('/geo/countries.json').then(r => r.json()).then(setCountries, () => {}); }, []);
  useEffect(() => {
    let current = true; setCities([]);
    if (country) fetch(`/geo/${country}.json`).then(r => r.json()).then((list: string[]) => current && setCities(list.map(c => [c, c])), () => {});
    return () => { current = false; };
  }, [country]);
  return { countries, cities };
}

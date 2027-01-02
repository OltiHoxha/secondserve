import { useEffect, useRef, useState, FormEvent, PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { scene } from './scene';
import { Dropdown, usePlaces } from './Dropdown';
import './style.css';

type Listing = { id: number; shop: string; country: string; city: string; address: string; has_photo: boolean; title: string; about: string; allergens: string; price: number; left_count: number; until: string };
type SavedReservation = { id: number; code: string; shop: string; title: string; address: string; until: string; savedAt: number };
const RESERVATIONS_KEY = 'resqo-reservations';
function loadReservations(): SavedReservation[] {
  try { const value = JSON.parse(localStorage.getItem(RESERVATIONS_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
}
const ERRORS: Record<number, string> = { 401: 'Wrong shop password.', 402: 'Your subscription has ended.', 404: 'Code not found or already used.', 413: 'That photo is too big.', 415: 'That photo could not be used.', 409: 'That one is gone.', 429: 'Too many requests. Please wait before trying again.', 503: 'This is not set up yet. Check the server settings.' };
async function api(action: string, body: object) {
  const res = await fetch('/api/' + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (!res) throw new Error('Could not connect. Check your internet connection and try again.');
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const error = new Error(ERRORS[res.status] ?? 'That did not work. Check the fields and try again.') as Error & { status?: number; code?: string; retryAfter?: number };
    Object.assign(error, { status: res.status, ...data });
    throw error;
  }
  return res.json();
}
function tilt(e: PointerEvent<HTMLElement>) {
  const el = e.currentTarget, r = el.getBoundingClientRect();
  el.style.transform = `rotateY(${((e.clientX - r.left) / r.width - .5) * 14}deg) rotateX(${(.5 - (e.clientY - r.top) / r.height) * 14}deg)`;
}

// Shrinks the photo to a small JPEG, which also removes location data.
async function shrink(file: File) {
  const img = await createImageBitmap(file), k = Math.min(1, 900 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = img.width * k; c.height = img.height * k; c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .72).split(',')[1];
}

function Card({ l, onReserved }: { l: Listing; onReserved: (reservation: SavedReservation) => void }) {
  const [msg, set] = useState(''), [busy, wait] = useState(false);
  async function reserve() {
    wait(true);
    try {
      const { code } = await api('reserve', { id: l.id });
      onReserved({ id: l.id, code, shop: l.shop, title: l.title, address: `${l.address}, ${l.city}`, until: l.until, savedAt: Date.now() });
      set('Reservation saved on this device.');
    } catch (e) { set((e as Error).message); }
    finally { wait(false); }
  }
  return <article onPointerMove={tilt} onPointerLeave={e => (e.currentTarget.style.transform = '')}>
    {l.has_photo && <img src={`/api/photo?id=${l.id}`} alt={l.title} width="400" height="300" loading="lazy" />}<small>{l.shop}<br />{l.address}, {l.city}, {new Intl.DisplayNames(['en'], { type: 'region' }).of(l.country)}</small><h3>{l.title}</h3><p>{l.about}</p><p className="fine">Allergens: {l.allergens}</p>
    <p className="price">€{l.price.toFixed(2)} <span>{l.left_count} left, ends at {new Date(l.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></p>
    <button onClick={reserve} disabled={busy || !l.left_count}>{l.left_count ? 'Reserve one' : 'All taken'}</button>
    {msg && <p role="status"><b>{msg}</b></p>}</article>;
}

function Shop() {
  const empty = { password: '', shop: '', country: '', city: '', address: '', photo: '', title: '', about: '', allergens: '', price: '', count: '', minutes: '' };
  const [f, set] = useState(empty), [msg, say] = useState(''), [busy, wait] = useState(false), [lockSeconds, setLockSeconds] = useState(0);
  const [pickupPassword, setPickupPassword] = useState(''), [pickupCode, setPickupCode] = useState('');
  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => setLockSeconds(s => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds > 0]);
  const { countries, cities } = usePlaces(f.country);
  const field = (name: keyof typeof empty, label: string, type = 'text') =>
    <label>{label}<input type={type} step={name === 'price' ? '0.01' : undefined} value={f[name]} onChange={e => set({ ...f, [name]: e.target.value })} /></label>;
  const run = async (fn: () => Promise<string>) => { wait(true); try { say(await fn()); } catch (e) { const error = e as Error & { code?: string; retryAfter?: number }; if (error.code === 'SHOP_LOCKED') { setLockSeconds(error.retryAfter ?? 30); say('Too many incorrect passwords.'); } else say(error.message); } finally { wait(false); } };
  const publish = (e: FormEvent) => { e.preventDefault(); run(async () => { if (!f.country || !f.city) throw new Error('Choose a country and a city.'); await api('publish', f); set({ ...empty, password: f.password, shop: f.shop, country: f.country, city: f.city, address: f.address }); (e.target as HTMLFormElement).reset(); window.dispatchEvent(new Event('offers')); return 'Your food is live.'; }); };
  const collect = (e: FormEvent) => { e.preventDefault(); run(async () => { await api('collect', { password: pickupPassword, code: pickupCode }); setPickupCode(''); (e.target as HTMLFormElement).reset(); return 'Collected. One meal saved.'; }); };
  return <>
    <form onSubmit={publish}>
      {field('password', 'Shop password', 'password')}{field('shop', 'Shop name')}<Dropdown label="Country" options={countries} value={f.country} onChange={country => set(x => ({ ...x, country, city: '' }))} />
      <Dropdown label="City" options={cities} value={f.city} custom disabled={!f.country} onChange={city => set(x => ({ ...x, city }))} />
      {field('address', 'Address')}{field('title', 'What is left?')}
      {field('about', 'Short description')}{field('allergens', 'Allergens (write none if none)')}{field('price', 'Price in euros', 'number')}{field('count', 'Portions', 'number')}{field('minutes', 'Minutes until pickup closes (5 to 1440)', 'number')}
      {Number(f.minutes) > 0 && <p className="fine">Ends at {new Date(Date.now() + Number(f.minutes) * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>}
      <label>Photo of the food<input type="file" accept="image/*" onChange={e => { const file = e.target.files?.[0]; set(x => ({ ...x, photo: '' })); if (file) run(async () => { const photo = await shrink(file); set(x => ({ ...x, photo })); return 'Photo ready.'; }); }} /></label>
      {f.photo && <img className="preview" src={'data:image/jpeg;base64,' + f.photo} alt="Your photo" />}
      <button type="button" onClick={() => run(async () => { const { about } = await api('describe', f); set(x => ({ ...x, about })); return 'Read the draft before publishing.'; })}>Write it with AI</button>
      <button disabled={busy}>Publish</button>
    </form>
    <form onSubmit={collect}>
      <h3>Confirm a pickup</h3>
      <p className="fine">To confirm a collection, you only need your shop password and the customer's 8-character pickup code. The food listing details are not required.</p>
      <label>Shop password<input type="password" value={pickupPassword} onChange={e => setPickupPassword(e.target.value)} required /></label>
      <label>Customer pickup code<input type="text" value={pickupCode} onChange={e => setPickupCode(e.target.value.toUpperCase())} maxLength={8} minLength={8} autoComplete="off" required /></label>
      <button disabled={busy || !pickupPassword || pickupCode.length !== 8}>Confirm pickup</button>
    </form>
    <p role="status" aria-live="polite">{lockSeconds > 0 ? `Too many incorrect passwords. Try again in ${lockSeconds} second${lockSeconds === 1 ? '' : 's'}.` : msg}</p>
  </>;
}

function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [data, set] = useState<{ offers: Listing[]; saved: number }>({ offers: [], saved: 0 });
  const [reservations, setReservations] = useState<SavedReservation[]>(loadReservations);
  const [listingsVisible, setListingsVisible] = useState(true);
  function saveReservation(reservation: SavedReservation) {
    setReservations(current => {
      const next = [...current, reservation];
      try { localStorage.setItem(RESERVATIONS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }
  function removeReservation(savedAt: number) {
    setReservations(current => {
      const next = current.filter(r => r.savedAt !== savedAt);
      try { localStorage.setItem(RESERVATIONS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }
  const [country, setCountry] = useState(''), [city, setCity] = useState(''), places = usePlaces(country);
  const shown = data.offers.filter(l => (!country || l.country === country) && (!city || l.city === city));
  useEffect(() => {
    const load = () => fetch('/api/offers').then(r => r.ok ? r.json().then(set) : null).catch(() => {});
    load(); const timer = setInterval(() => !document.hidden && load(), 10000), soon = () => setTimeout(load, 300);
    addEventListener('offers', soon); addEventListener('click', soon);
    return () => { clearInterval(timer); removeEventListener('offers', soon); removeEventListener('click', soon); };
  }, []);
  useEffect(() => { try { return scene(canvas.current!); } catch { canvas.current!.hidden = true; } }, []);
  useEffect(() => {
    const io = new IntersectionObserver(es => es.forEach(e => e.isIntersecting && e.target.classList.add('seen')), { threshold: 0 });
    document.querySelectorAll('.reveal').forEach(el => io.observe(el)); return () => io.disconnect();
  }, []);
  return <>
    <nav><b>Resqo</b><a href="#food">Find food</a><a href="#shop">For shops</a></nav>
    <header><canvas ref={canvas} aria-hidden="true" /><h1>Good food.<br />Second chance.</h1><p>Reserve today’s unsold food from shops near you, before it gets thrown away.</p><a className="cta" href="#food">See what’s left</a></header>
    <section className="steps reveal">{[['Shops list', 'A bakery posts what did not sell.'], ['You reserve', 'Take a portion and get a pickup code.'], ['Nothing wasted', 'Show the code, pay at the counter.']].map(([t, d], i) => <div key={t}><i>{i + 1}</i><h3>{t}</h3><p>{d}</p></div>)}</section>
    <section id="food" className="reveal">
      {reservations.length > 0 && <div className="reservations" aria-live="polite"><h2>Your reservations</h2><p>Your pickup codes are saved in this browser on this device. They will still be here if you refresh or reopen Resqo. Keep this device and browser data until you collect your food.</p>
        {reservations.map((r, i) => <article key={`${r.savedAt}-${i}`}><h3>{r.title}</h3><p>{r.shop} · {r.address}</p><p><b>Pickup code: <span>{r.code}</span></b></p><p className="fine">Pickup closes at {new Date(r.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p><button type="button" onClick={() => removeReservation(r.savedAt)}>Remove saved code</button></article>)}
      </div>}
      <h2>Available now</h2><p>Meals rescued so far: {data.saved}</p>
      <button type="button" onClick={() => setListingsVisible(v => !v)} aria-expanded={listingsVisible} aria-controls="available-listings">{listingsVisible ? 'Hide all listings' : `Show all listings (${shown.length})`}</button>
      {listingsVisible && <>
        <div className="filters"><Dropdown label="Country" options={[['', 'All countries'], ...places.countries]} value={country} onChange={v => { setCountry(v); setCity(''); }} />
        <Dropdown label="City" options={[['', 'All cities'], ...places.cities]} value={city} custom disabled={!country} onChange={setCity} /></div>
        <div id="available-listings" className="grid">{shown.map(l => <Card key={l.id} l={l} onReserved={saveReservation} />)}</div>{!shown.length && <p>Nothing listed here right now.</p>}
      </>}
    </section>
    <section id="shop" className="reveal"><h2>Sell what’s left</h2><Shop /></section>
    <footer><p>Own a business? Email <a href="mailto:hoxhawebs@gmail.com">hoxhawebs@gmail.com</a> for the shop password.</p><small>City data from <a href="https://www.geonames.org">GeoNames</a>, CC BY 4.0.</small></footer></>;
}
createRoot(document.getElementById('root')!).render(<App />);

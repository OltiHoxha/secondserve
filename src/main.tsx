import { useEffect, useRef, useState, FormEvent, PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { scene } from './scene';
import { Dropdown, usePlaces } from './Dropdown';
import { Legal } from './Legal';
import './style.css';

type Listing = { id: number; shop: string; country: string; city: string; address: string; has_photo: boolean; item_type: 'food'|'clothing'|'retail'; item_condition: string; condition_notes: string; title: string; about: string; allergens: string; price: number; original_price: number | null; left_count: number; until: string };
type SavedReservation = { id: number; code: string; shop: string; title: string; address: string; city: string; until: string; expires_at: string; time_zone: string; collected: boolean };
type CustomerAccount = { email: string; name: string };

const ERRORS: Record<number, string> = { 401: 'Incorrect login details or your session has expired.', 402: 'Your subscription has ended.', 404: 'Code not found or already used.', 413: 'That photo is too big.', 415: 'That photo could not be used.', 409: 'That email is already registered or the listing is gone.', 422: 'Choose a password different from your current password and one not used by another customer.', 429: 'Too many requests. Please wait before trying again.', 502: 'The verification email could not be sent. Check the SMTP settings in Vercel.', 503: 'This is not set up yet. Check the server settings.', 428: 'This account needs a verified email address before it can sign in. Ask the Resqo administrator to add one.' };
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
  if(file.size>8*1024*1024) throw new Error('Please choose an image smaller than 8 MB.');
  const img = await createImageBitmap(file);
  if(img.width*img.height>40000000){img.close();throw new Error('This image is too large to process.');}
  const k = Math.min(1, 900 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = img.width * k; c.height = img.height * k; c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const result=c.toDataURL('image/jpeg', .72).split(',')[1];img.close();return result;
}

function Card({ l, customer, onReserved }: { l: Listing; customer: boolean; onReserved: () => void }) {
  const [msg, set] = useState(''), [busy, wait] = useState(false);
  async function reserve() {
    wait(true);
    try {
      if (!customer) { set('Krijoni llogari ose hyni për të rezervuar.'); document.getElementById('account')?.scrollIntoView({ behavior: 'smooth' }); return; }
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const { code } = await api('reserve', { id: l.id, timeZone });
      await onReserved();
      set('Rezervimi u ruajt në llogarinë tuaj.');
    } catch (e) { set((e as Error).message); }
    finally { wait(false); }
  }
  return <article onPointerMove={tilt} onPointerLeave={e => (e.currentTarget.style.transform = '')}>
    {l.has_photo && <img src={`/api/photo?id=${l.id}`} alt={l.title} width="400" height="300" loading="lazy" />}<small>{l.shop}<br />{l.address}, {l.city}, Kosovë</small><span className="pickup-tag">VETËM TËRHEQJE</span><span className="item-type-tag">{l.item_type==='food'?'USHQIM':l.item_type==='clothing'?'VESHJE':'ARTIKULL'}</span><h3>{l.title}</h3><p>{l.about}</p>{l.item_type==='food'?<p className="fine">Alergjenët: {l.allergens||'Të padeklaruar'}</p>:<p className="fine">Gjendja: {{new:'I ri',good:'I mirë',used:'I përdorur',defective:'Me defekt'}[l.item_condition]||l.item_condition}{l.condition_notes?' · '+l.condition_notes:''}</p>}
    <p className="price"><span className="current-price">€{l.price.toFixed(2)}</span>{l.original_price != null && l.original_price > l.price && <><del className="original-price">€{l.original_price.toFixed(2)}</del><span className="discount-badge">{Math.round((1 - l.price / l.original_price) * 100)}% OFF</span></>}<span className="price-meta">{l.left_count} në dispozicion · deri në {new Date(l.until).toLocaleTimeString('sq-XK', { hour: '2-digit', minute: '2-digit' })}</span></p>
    <button onClick={reserve} disabled={busy || !l.left_count}>{l.left_count ? 'Rezervo' : 'Të gjitha u rezervuan'}</button>
    {msg && <p role="status"><b>{msg}</b></p>}</article>;
}

function ConfirmDialog({ open, title, description, confirmLabel = 'Delete permanently', busy = false, onCancel, onConfirm }: { open: boolean; title: string; description: string; confirmLabel?: string; busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onCancel(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open, busy, onCancel]);
  if (!open) return null;
  return <div className="confirm-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
    <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-description">
      <div className="confirm-icon" aria-hidden="true">!</div>
      <p className="confirm-eyebrow">RESQO · VEPRIM I LLOGARISË</p>
      <h2 id="confirm-title">{title}</h2>
      <p id="confirm-description">{description}</p>
      <div className="confirm-actions">
        <button type="button" className="confirm-cancel" onClick={onCancel} disabled={busy}>Mbaje llogarinë</button>
        <button type="button" className="confirm-delete" onClick={onConfirm} disabled={busy}>{busy ? 'Deleting…' : confirmLabel}</button>
      </div>
      <small>Ky veprim nuk mund të zhbëhet.</small>
    </section>
  </div>;
}

function SixDigitCodeInput({ code, setCode, readOnly = false }: { code: string; setCode: (value: string) => void; readOnly?: boolean }) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => { inputs.current[0]?.focus(); }, []);
  const updateDigit = (index: number, value: string) => {
    const digits = code.split('');
    const entered = value.replace(/\D/g, '').slice(0, 6 - index);
    if (entered.length > 1) {
      entered.split('').forEach((digit, offset) => { digits[index + offset] = digit; });
      setCode(digits.join('').slice(0, 6));
      inputs.current[Math.min(index + entered.length, 5)]?.focus();
      return;
    }
    if (entered) digits[index] = entered;
    else digits.splice(index, 1);
    setCode(digits.join('').slice(0, 6));
    if (entered && index < 5) inputs.current[index + 1]?.focus();
  };
  return <fieldset className="code-fieldset">
    <legend>Kodi 6-shifror i verifikimit</legend>
    <div className="code-boxes" role="group" aria-label="Kodi 6-shifror i verifikimit">
      {Array.from({ length: 6 }, (_, index) => <input
        key={index}
        ref={element => { inputs.current[index] = element; }}
        className="code-digit"
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={index === 0 ? 6 : 1}
        value={code[index] || ''}
        readOnly={readOnly}
        required={index === 0}
        aria-label={'Digit ' + (index + 1) + ' of 6'}
        autoComplete={index === 0 ? 'one-time-code' : 'off'}
        onChange={event => updateDigit(index, event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Backspace' && !code[index] && index > 0) inputs.current[index - 1]?.focus();
          if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); inputs.current[index - 1]?.focus(); }
          if (event.key === 'ArrowRight' && index < 5) { event.preventDefault(); inputs.current[index + 1]?.focus(); }
        }}
        onPaste={event => {
          const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
          if (!pasted) return;
          event.preventDefault();
          setCode(pasted);
          inputs.current[Math.min(pasted.length, 5)]?.focus();
        }}
      />)}
    </div>
  </fieldset>;
}

function FjalëkalimiField({ label, value, onChange, autoComplete, placeholder, minLength = 8 }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string; placeholder?: string; minLength?: number }) {
  const [visible,setVisible]=useState(false);
  return <label>{label}<span className="password-wrap"><input type={visible?'text':'password'} value={value} onChange={e=>onChange(e.target.value)} required minLength={minLength} maxLength={200} autoComplete={autoComplete} placeholder={placeholder}/><button className="password-eye" type="button" onClick={()=>setVisible(v=>!v)} aria-label={visible?'Hide password':'Show password'} title={visible?'Hide password':'Show password'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>{visible&&<path d="m4 4 16 16"/>}</svg></button></span></label>;
}

function Customer({ account, onLogin }: { account: CustomerAccount | null; onLogin: (account: CustomerAccount | null) => void }) {
  const [mode,setMode]=useState<'login'|'register'|'verify'|'login-verify'|'forgot'|'reset-code'|'reset-password'>('register');
  const [email,setEmail]=useState(''),[name,setName]=useState(''),[password,setFjalëkalimi]=useState(''),[confirmFjalëkalimi,setConfirmFjalëkalimi]=useState('');
  const [code,setCode]=useState(''),[loginChallenge,setLoginChallenge]=useState(''),[rememberDevice,setRememberDevice]=useState(false),[msg,say]=useState(''),[busy,wait]=useState(false),[cooldown,setCooldown]=useState(0),[acceptedTerms,setAcceptedTerms]=useState(false),[confirmDelete,setConfirmDelete]=useState(false);
  useEffect(()=>{if(cooldown<=0)return;const timer=setTimeout(()=>setCooldown(v=>Math.max(0,v-1)),1000);return()=>clearTimeout(timer);},[cooldown]);
  const switchMode=(next:typeof mode)=>{setMode(next);say('');setFjalëkalimi('');setConfirmFjalëkalimi('');setCode('');setLoginChallenge('');setRememberDevice(false);setAcceptedTerms(false);};
  const run=async(e:FormEvent)=>{e.preventDefault();wait(true);say('');try{
    if(mode==='register'){
      if(!acceptedTerms)throw new Error('Please read and accept the Privacy Policy and Terms of Service to continue.');
      if(password!==confirmFjalëkalimi)throw new Error('Your passwords do not match.');
      await api('registerCustomer',{name,email,password,confirmFjalëkalimi});setMode('verify');setCode('');say('We sent a six-digit verification code to your email. Enter it below to finish creating your account.');
    }else if(mode==='verify'){
      const result=await api('verifyCustomerRegistration',{email,code});onLogin(result.customer);setFjalëkalimi('');setConfirmFjalëkalimi('');say('Email verified. Your account is ready.');
    }else if(mode==='login'){
      const result=await api('login',{role:'customer',email,password});
      if(result.verificationRequired){setLoginChallenge(result.challengeId);setCode('');setRememberDevice(false);setMode('login-verify');say('We sent a six-digit code to '+result.emailHint+'.');}
      else {onLogin(result.customer);setFjalëkalimi('');say('Mirë se u kthyet.');}
    }else if(mode==='login-verify'){
      const result=await api('verifyLogin',{challengeId:loginChallenge,code,rememberDevice});onLogin(result.customer);setFjalëkalimi('');setLoginChallenge('');say('Mirë se u kthyet.');
    }else if(mode==='forgot'){
      await api('requestFjalëkalimiReset',{email});setMode('reset-code');setCooldown(30);say('If an account exists for that email, a verification code has been sent. Check your inbox.');
    }else if(mode==='reset-code'){
      await api('verifyFjalëkalimiResetCode',{email,code});setMode('reset-password');setFjalëkalimi('');setConfirmFjalëkalimi('');say('Code verified. Choose your new password below.');
    }else if(mode==='reset-password'){
      if(password!==confirmFjalëkalimi)throw new Error('Your new passwords do not match.');
      const result=await api('resetCustomerFjalëkalimi',{email,code,password,confirmFjalëkalimi});switchMode('login');say(result.message);
    }
  }catch(err){say((err as Error).message)}finally{wait(false)}};
  const resend=async()=>{if(cooldown>0||busy)return;wait(true);say('');try{await api('requestFjalëkalimiReset',{email});setCooldown(30);say('A new code has been requested. Check your inbox.');}catch(err){say((err as Error).message);if((err as any).status===429)setCooldown(30)}finally{wait(false)}};
  const logout=async()=>{wait(true);try{await api('logout',{});onLogin(null);say('Dolët nga llogaria.')}catch(e){say((e as Error).message)}finally{wait(false)}};
  const forgetDevices=async()=>{wait(true);try{await api('forgetDevices',{});say('All remembered devices have been signed out. You will need an email code next time you log in.')}catch(e){say((e as Error).message)}finally{wait(false)}};
  const runDelete=async()=>{wait(true);say('');try{await api('deleteCustomerAccount',{});window.location.reload();}catch(e){say((e as Error).message);wait(false)}};
  if(account)return <div><h3>Hello, {account.name}</h3><p className="fine">Your reservations are saved to your Resqo account.</p><button type="button" onClick={logout} disabled={busy}>Dil</button><button type="button" className="text-action" onClick={forgetDevices} disabled={busy}>Forget remembered devices</button><button type="button" className="danger-action" disabled={busy} onClick={()=>setConfirmDelete(true)}>Fshi llogarinë time</button><p role="status">{msg}</p><ConfirmDialog open={confirmDelete} title="Të fshihet llogaria juaj?" description="Your customer account, profile details, reservations and active sessions will be erased. Any uncollected portions will be returned to available stock." busy={busy} onCancel={()=>setConfirmDelete(false)} onConfirm={()=>{setConfirmDelete(false);void runDelete();}} /></div>;
  return <>
    <div className="auth-switch"><button type="button" className={mode==='register'?'selected':''} onClick={()=>switchMode('register')} disabled={busy}>Krijo llogari</button><button type="button" className={mode==='login'?'selected':''} onClick={()=>switchMode('login')} disabled={busy}>Hyr</button></div>
    <form onSubmit={run}>
      <h3>{mode==='register'?'Create your customer account':mode==='verify'?'Verify your email':mode==='login-verify'?'Verify your login':mode==='login'?'Customer login':mode==='forgot'?'Forgot your password?':mode==='reset-code'?'Verify your reset code':'Choose a new password'}</h3>
      <label>Adresa e emailit<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required maxLength={254} autoComplete="off" placeholder="you@example.com" readOnly={mode==='verify'||mode==='login-verify'}/></label>
      {mode==='register'&&<><label>Emri juaj<input value={name} onChange={e=>setName(e.target.value)} required maxLength={80} autoComplete="name" placeholder="Your full name"/></label><FjalëkalimiField label="Fjalëkalimi" value={password} onChange={setFjalëkalimi} autoComplete="off" placeholder="Të paktën 8 karaktere"/><FjalëkalimiField label="Konfirmo fjalëkalimin" value={confirmFjalëkalimi} onChange={setConfirmFjalëkalimi} autoComplete="off" placeholder="Shkruani përsëri fjalëkalimin"/><label className="terms-consent"><input type="checkbox" checked={acceptedTerms} onChange={e=>setAcceptedTerms(e.target.checked)} required/><span>I have read and agree to the <a href="/legal#privacy">Privacy Policy</a> and <a href="/legal#terms">Terms of Service</a>.</span></label></>}
      {mode==='verify'&&<><SixDigitCodeInput code={code} setCode={setCode}/><p className="fine">The code expires in 3 minutes. If it expires, go back to signup and submit again to request a new one.</p></>}
      {mode==='login-verify'&&<><SixDigitCodeInput code={code} setCode={setCode}/><label className="remember-device"><input type="checkbox" checked={rememberDevice} onChange={e=>setRememberDevice(e.target.checked)}/><span><b>Mbaje mend këtë pajisje</b><small>Skip email verification on this device for 30 days.</small></span></label><p className="fine">The code expires in 3 minutes. You can return to login and try again if it expires.</p></>}
      {mode==='login'&&<FjalëkalimiField label="Fjalëkalimi" value={password} onChange={setFjalëkalimi} autoComplete="off" placeholder="Enter your password"/>}
      {mode==='forgot'&&<p className="fine">We'll email you a six-digit code. It expires after 3 minutes.</p>}
      {(mode==='reset-code'||mode==='reset-password')&&<><SixDigitCodeInput code={code} setCode={setCode} readOnly={mode==='reset-password'}/>{mode==='reset-code'?<><p className="fine">Enter the code sent to your email. It expires in 3 minutes.</p><button type="button" className="secondary-action" onClick={resend} disabled={busy||cooldown>0}>{cooldown>0?'Resend code in '+cooldown+'s':'Resend verification code'}</button></>:<><p className="fine">Your code is verified. Choose a new password, then confirm it.</p><FjalëkalimiField label="New password" value={password} onChange={setFjalëkalimi} autoComplete="off" placeholder="Të paktën 8 karaktere"/><FjalëkalimiField label="Confirm new password" value={confirmFjalëkalimi} onChange={setConfirmFjalëkalimi} autoComplete="off" placeholder="Enter your new password again"/></>}</>}
      <button disabled={busy}>{mode==='register'?'Vazhdo':mode==='verify'?'Verify email and create account':mode==='login-verify'?'Verify and log in':mode==='login'?'Hyr':mode==='forgot'?'Send verification code':mode==='reset-code'?'Verify code':'Save new password'}</button>
      {mode==='login'&&<button type="button" className="text-action" onClick={()=>switchMode('forgot')}>Keni harruar fjalëkalimin?</button>}
      {mode!=='login'&&<button type="button" className="text-action" onClick={()=>switchMode('login')} disabled={busy}>Kthehu te hyrja</button>}
      <p role="status" aria-live="polite">{msg}</p>
    </form>
  </>;
}
function Shop() {
  const [account,setAccount]=useState<{name:string;country:string;city:string;address:string}|null>(null),[confirmDelete,setConfirmDelete]=useState(false);
  const [name,setName]=useState(''),[password,setFjalëkalimi]=useState(''),[pickupCode,setPickupCode]=useState('');
  const [deleteOfferId,setDeleteOfferId]=useState<number|null>(null);
  const [f,set]=useState({itemType:'food',itemCondition:'good',conditionNotes:'',title:'',about:'',allergens:'',originalPrice:'',price:'',count:'',minutes:'',photo:''});
  const [msg,say]=useState(''),[busy,wait]=useState(false),[myOffers,setMyOffers]=useState<any[]>([]);
  const refreshOffers=async()=>{const result=await api('myOffers',{});setMyOffers(result.offers);};
  useEffect(()=>{api('me',{}).then(async r=>{if(r.role==='shop'){setAccount(r.shop);await refreshOffers();}}).catch(()=>{});},[]);
  const run=async(fn:()=>Promise<string>)=>{wait(true);try{say(await fn())}catch(e){say((e as Error).message)}finally{wait(false)}};
  const login=(e:FormEvent)=>{e.preventDefault();run(async()=>{await api('login',{role:'shop',name,password});const me=await api('me',{});setAccount(me.shop);await refreshOffers();setFjalëkalimi('');return 'Welcome, '+me.shop.name+'.';})};
  const deleteListing=()=>{if(deleteOfferId===null)return;run(async()=>{await api('deleteMyOffer',{id:deleteOfferId});setDeleteOfferId(null);await refreshOffers();window.dispatchEvent(new Event('offers'));return 'Your listing was deleted.';});};
  const publish=(e:FormEvent)=>{e.preventDefault();run(async()=>{await api('publish',f);await refreshOffers();set({itemType:'food',itemCondition:'good',conditionNotes:'',title:'',about:'',allergens:'',originalPrice:'',price:'',count:'',minutes:'',photo:''});(e.target as HTMLFormElement).reset();window.dispatchEvent(new Event('offers'));return 'Your food is live.';})};
  const collect=(e:FormEvent)=>{e.preventDefault();run(async()=>{await api('collect',{code:pickupCode});setPickupCode('');return 'Collected. One meal saved.';})};
  const logout=()=>run(async()=>{await api('logout',{});setAccount(null);setMyOffers([]);return 'Dolët nga llogaria.';});
  const deleteAccount=()=>setConfirmDelete(true);
  const confirmShopDeletion=()=>{setConfirmDelete(false);run(async()=>{await api('deleteShopAccount',{});window.location.reload();return 'The shop account and its stored shop data have been deleted.';});};
  if(!account)return <form onSubmit={login}><h3>Hyrja e dyqanit</h3><label>Emri i dyqanit<input value={name} onChange={e=>setName(e.target.value)} required autoComplete="username"/></label><FjalëkalimiField label="Fjalëkalimi" value={password} onChange={setFjalëkalimi} autoComplete="off" placeholder="Enter your shop password" minLength={12}/><button disabled={busy}>Hyr</button><p role="status">{msg}</p><p className="fine">Llogaritë e dyqaneve krijohen nga administratori i Resqo.</p></form>;
  return <>
    <div><h3>{account.name}</h3><p className="fine">{account.address}, {account.city}, {new Intl.DisplayNames(['en'],{type:'region'}).of(account.country)}</p><button type="button" onClick={logout} disabled={busy}>Dil</button><button type="button" className="danger-action" onClick={deleteAccount} disabled={busy}>Fshi llogarinë e dyqanit</button><ConfirmDialog open={confirmDelete} title="Delete this shop?" description="The shop account, login sessions, all listings, photos and customer reservations attached to those listings will be erased." busy={busy} onCancel={()=>setConfirmDelete(false)} onConfirm={confirmShopDeletion} /></div>
    <form onSubmit={publish}><h3>Publiko ofertë të re</h3>
      <label>Lloji i ofertës<select value={f.itemType} onChange={e=>set(x=>({...x,itemType:e.target.value}))}><option value="food">Ushqim i tepërt</option><option value="clothing">Veshje</option><option value="retail">Artikuj të tjerë</option></select></label>
      <label>Emri i produktit<input value={f.title} onChange={e=>set(x=>({...x,title:e.target.value}))} required maxLength={60}/></label>
      <label>Përshkrimi<input value={f.about} onChange={e=>set(x=>({...x,about:e.target.value}))} required maxLength={200}/></label>
      {f.itemType==='food'?<label>Alergjenët (shkruani 'asnjë' nëse nuk ka)<input value={f.allergens} onChange={e=>set(x=>({...x,allergens:e.target.value}))} required maxLength={100}/></label>:<><label>Gjendja e artikullit<select value={f.itemCondition} onChange={e=>set(x=>({...x,itemCondition:e.target.value}))}><option value="new">I ri</option><option value="good">I mirë</option><option value="used">I përdorur</option><option value="defective">Me defekt</option></select></label><label>Defektet ose shenjat e përdorimit<input value={f.conditionNotes} onChange={e=>set(x=>({...x,conditionNotes:e.target.value}))} required maxLength={300} placeholder="P.sh. njollë e vogël në mëngën e majtë"/></label></>}
      <p className="fine"><strong>Çmim i reduktuar.</strong> Çmimi në Resqo duhet të jetë më i ulët se çmimi i zakonshëm. Përshkruani çdo mangësi qartë dhe saktë.</p><label>Çmimi i zakonshëm në dyqan (€)<input type="number" min="0.01" step="0.01" value={f.originalPrice} onChange={e=>set(x=>({...x,originalPrice:e.target.value}))} required/></label>
      <label>Çmimi i reduktuar në Resqo (€)<input type="number" min="0" step="0.01" value={f.price} onChange={e=>set(x=>({...x,price:e.target.value}))} required/></label>
      <label>Sasia në dispozicion<input type="number" min="1" max="50" step="1" value={f.count} onChange={e=>set(x=>({...x,count:e.target.value}))} required/></label>
      <label>Minuta deri në mbylljen e ofertës (5–1440)<input type="number" min="5" max="1440" step="1" value={f.minutes} onChange={e=>set(x=>({...x,minutes:e.target.value}))} required/></label>
      {f.originalPrice!==''&&f.price!==''&&Number(f.originalPrice)>Number(f.price)&&<p className="fine">Customer saves €{(Number(f.originalPrice)-Number(f.price)).toFixed(2)} ({Math.round((1-Number(f.price)/Number(f.originalPrice))*100)}% off).</p>}
      {Number(f.minutes)>0&&<p className="fine">Ends at {new Date(Date.now()+Number(f.minutes)*60000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</p>}
      <label>Fotografia e produktit<input type="file" accept="image/*" disabled={busy} onChange={e=>{const file=e.target.files?.[0];set(x=>({...x,photo:''}));if(file)run(async()=>{const photo=await shrink(file);set(x=>({...x,photo}));return 'Photo ready.';});}}/></label>
      {f.photo&&<img className="preview" src={'data:image/jpeg;base64,'+f.photo} alt="Your food preview"/>}
      <button type="button" disabled={busy} onClick={()=>run(async()=>{const result=await api('describe',f);set(x=>({...x,about:result.about}));return 'Read the draft before publishing.';})}>Gjenero përshkrimin me AI</button>
      <button disabled={busy}>Publiko ofertën</button>
    </form>
    <h3>Ofertat tuaja</h3>{myOffers.map(o=>{const expired=new Date(o.until).getTime()<=Date.now();return <article key={o.id} className="shop-listing-card"><b>{o.title}</b><p>{o.left_count} portions · <strong>€{Number(o.price).toFixed(2)}</strong>{o.original_price!=null&&<> · <del>€{Number(o.original_price).toFixed(2)}</del> · {Math.round((1-Number(o.price)/Number(o.original_price))*100)}% off</>} · ends {new Date(o.until).toLocaleString()}</p><p className="fine">{expired?'Expired listing':'Active listing'}</p><button type="button" className="danger-action" disabled={busy} onClick={()=>setDeleteOfferId(o.id)}>Fshi ofertën</button></article>;})}{!myOffers.length&&<p className='fine'>Nuk keni ende oferta.</p>}<ConfirmDialog open={deleteOfferId!==null} title="Delete this listing?" description="This hides the listing from customers. Any existing reservations remain valid for pickup until 11:59 p.m. Kosovo local time on the day they were made." busy={busy} onCancel={()=>setDeleteOfferId(null)} onConfirm={deleteListing}/>
    <form onSubmit={collect}><h3>Confirm a pickup</h3><p className="fine">Enter the customer's 8-character pickup code.</p><label>Kodi i tërheqjes<input value={pickupCode} onChange={e=>setPickupCode(e.target.value.toUpperCase())} minLength={8} maxLength={8} required autoComplete="off"/></label><button disabled={busy||pickupCode.length!==8}>Konfirmo tërheqjen</button></form>
    <p role="status" aria-live="polite">{msg}</p>
  </>;
}

function Admin() {
  const [role,setRole]=useState(false),[password,setFjalëkalimi]=useState(''),[msg,say]=useState(''),[busy,wait]=useState(false);
  const [shops,setShops]=useState<any[]>([]),[offers,setOffers]=useState<any[]>([]);
  const [shopFjalëkalimis,setShopFjalëkalimis]=useState<Record<number,string>>({});
  const [form,setForm]=useState({name:'',password:'',country:'XK',city:'Pristina',address:''});
  const [loginChallenge,setLoginChallenge]=useState(''),[loginCode,setLoginCode]=useState(''),[rememberDevice,setRememberDevice]=useState(false);
  const places=usePlaces('XK');
  const run=async(fn:()=>Promise<string>)=>{wait(true);try{say(await fn())}catch(e){say((e as Error).message)}finally{wait(false)}};
  const refresh=async()=>{const results=await Promise.all([api('adminShops',{}),api('adminOffers',{})]);setShops(results[0].shops);setOffers(results[1].offers);};
  useEffect(()=>{api('me',{}).then(r=>{if(r.role==='admin'){setRole(true);refresh().catch(e=>say(e.message));}}).catch(()=>{});},[]);
  const login=(e:FormEvent)=>{e.preventDefault();run(async()=>{const result=await api('login',{role:'admin',password});if(result.verificationRequired){setLoginChallenge(result.challengeId);setLoginCode('');setRememberDevice(false);return 'We sent a six-digit code to the administrator email.';}setRole(true);setFjalëkalimi('');await refresh();return 'Admin access granted.';})};
  const verifyAdminLogin=(e:FormEvent)=>{e.preventDefault();run(async()=>{await api('verifyLogin',{challengeId:loginChallenge,code:loginCode,rememberDevice});setRole(true);setFjalëkalimi('');setLoginChallenge('');setLoginCode('');await refresh();return 'Admin access granted.';})};
  const create=(e:FormEvent)=>{e.preventDefault();run(async()=>{await api('createShop',form);setForm({name:'',password:'',country:'XK',city:'Pristina',address:''});(e.target as HTMLFormElement).reset();await refresh();return 'Shop account created.';})};
  const logout=()=>run(async()=>{await api('logout',{});setRole(false);return 'Dolët nga llogaria.';});
  const forgetDevices=()=>run(async()=>{await api('forgetDevices',{});return 'All remembered administrator devices have been signed out.';});
  if(!role)return loginChallenge ? <form onSubmit={verifyAdminLogin}><h3>Verifiko hyrjen e administratorit</h3><p className="fine">A six-digit code has been sent to the Resqo administrator email. It expires in 3 minutes.</p><SixDigitCodeInput code={loginCode} setCode={setLoginCode}/><label className="remember-device"><input type="checkbox" checked={rememberDevice} onChange={e=>setRememberDevice(e.target.checked)}/><span><b>Mbaje mend këtë pajisje</b><small>Skip email verification here for 30 days.</small></span></label><button disabled={busy||loginCode.length!==6}>Verify and log in</button><button type="button" className="text-action" onClick={()=>{setLoginChallenge('');setLoginCode('');say('');}}>Kthehu te hyrja</button><p role="status">{msg}</p></form> : <form onSubmit={login}><h3>Hyrja e administratorit</h3><FjalëkalimiField label="Fjalëkalimi i administratorit" value={password} onChange={setFjalëkalimi} autoComplete="off" placeholder="Enter your admin password" minLength={16}/><button disabled={busy}>Hyr si administrator</button><p role="status">{msg}</p></form>;
  return <div className="admin-panel"><h3>Administrimi i Resqo</h3><button type="button" onClick={logout} disabled={busy}>Dil</button><button type="button" className="text-action" onClick={forgetDevices} disabled={busy}>Forget remembered devices</button>
    <form onSubmit={create}><h3>Krijo llogari për dyqan</h3>
      <label>Emri i dyqanit<input value={form.name} onChange={e=>setForm(x=>({...x,name:e.target.value}))} required maxLength={60}/></label>
      <FjalëkalimiField label="Shop password (at least 12 characters)" value={form.password} onChange={password=>setForm(x=>({...x,password}))} autoComplete="off" placeholder="At least 12 characters" minLength={12}/>
      <p className="fine">Shteti: Kosovë</p>
      <Dropdown label="Qyteti" options={places.cities} value={form.city} custom disabled={!form.country} onChange={city=>setForm(x=>({...x,city}))}/>
      <label>Full address<input value={form.address} onChange={e=>setForm(x=>({...x,address:e.target.value}))} required maxLength={120}/></label>
      <button disabled={busy}>Create shop</button>
    </form>
    <h3>Llogaritë e dyqaneve</h3>{shops.map(s=><article key={s.id} className="admin-shop-card"><b>{s.name}</b><p>{s.address}, {s.city} · {s.active?'Active':'Disabled'}</p><button type="button" disabled={busy} onClick={()=>run(async()=>{await api('setShopActive',{id:s.id,active:!s.active});await refresh();return s.active?'Shop disabled.':'Shop enabled.';})}>{s.active?'Disable':'Enable'} account</button><div className="admin-password-reset"><label>Set a new shop password<FjalëkalimiField label="New password (12+ characters)" value={shopFjalëkalimis[s.id]||''} onChange={value=>setShopFjalëkalimis(current=>({...current,[s.id]:value}))} autoComplete="off" minLength={12} placeholder="Enter a new password"/></label><button type="button" disabled={busy||(shopFjalëkalimis[s.id]||'').length<12} onClick={()=>run(async()=>{await api('setShopFjalëkalimi',{id:s.id,password:shopFjalëkalimis[s.id]});setShopFjalëkalimis(current=>({...current,[s.id]:''}));return 'Fjalëkalimi changed. All existing shop sessions were signed out.';})}>Change password</button></div></article>)}
    <h3>Të gjitha ofertat</h3>{offers.map(o=><article key={o.id}><b>{o.title}</b><p>{o.shop} · {o.address}, {o.city}</p><p className="fine">{o.left_count} portions · €{Number(o.price).toFixed(2)}{o.original_price!=null&&<> (was €{Number(o.original_price).toFixed(2)})</>} · {new Date(o.until).toLocaleString()}</p><button type="button" disabled={busy} onClick={()=>{if(confirm('Hide this listing? Any existing reservations remain valid until 11:59 p.m. Kosovo local time on the day they were made.'))run(async()=>{await api('deleteOffer',{id:o.id});await refresh();window.dispatchEvent(new Event('offers'));return 'Listing hidden. Existing reservations remain valid through their reservation day.';});}}>Fshi ofertën</button></article>)}
    <p role="status" aria-live="polite">{msg}</p>
  </div>;
}
function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [data, set] = useState<{ offers: Listing[]; saved: number }>({ offers: [], saved: 0 });
  const [reservations, setReservations] = useState<SavedReservation[]>([]);
  const [cancelingReservation, setCancelingReservation] = useState('');
  const [customer, setCustomer] = useState<CustomerAccount | null>(null);
  const [listingsVisible, setListingsVisible] = useState(true);
  const refreshReservations = async () => { const result = await api('customerReservations', {}); setReservations(result.reservations); };
  const cancelReservation = async (code: string) => {
    if (!confirm('Të anulohet rezervimi dhe produkti të kthehet në stokun e disponueshëm?')) return;
    setCancelingReservation(code);
    try { await api('cancelReservation', { code }); await refreshReservations(); window.dispatchEvent(new Event('offers')); }
    catch (error) { alert((error as Error).message); }
    finally { setCancelingReservation(''); }
  };
  const [country, setShteti] = useState('XK'), [city, setQyteti] = useState(''), places = usePlaces('XK');
  const shown = data.offers.filter(l => l.country === 'XK' && (!city || l.city === city));
  useEffect(() => { api('me',{}).then(async r=>{if(r.role==='customer'&&r.customer){setCustomer(r.customer);const saved=await api('customerReservations',{});setReservations(saved.reservations);}}).catch(()=>{}); }, []);
  useEffect(() => {
    const load = () => fetch('/api/offers').then(r => r.ok ? r.json().then(set) : null).catch(() => {});
    load(); const timer = setInterval(() => !document.hidden && load(), 10000), soon = () => setTimeout(load, 300);
    addEventListener('offers', soon);
    return () => { clearInterval(timer); removeEventListener('offers', soon); };
  }, []);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    try { return scene(element); } catch { element.hidden = true; }
  }, []);
  useEffect(() => {
    const io = new IntersectionObserver(es => es.forEach(e => e.isIntersecting && e.target.classList.add('seen')), { threshold: 0 });
    document.querySelectorAll('.reveal').forEach(el => io.observe(el)); return () => io.disconnect();
  }, []);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const closeOutside = (event: Event) => {
      if (!navRef.current?.contains(event.target as Node)) setMobileMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [mobileMenuOpen]);
  if (window.location.pathname.replace(/\/+$/, '') === '/legal') return <><nav><b>Resqo</b><a href="/">Back to Resqo</a></nav><Legal/><footer><a href="/">← Back to Resqo</a></footer></>;
  return <>
    <nav ref={navRef}>
      <b>Resqo</b>
      {customer && <span className="fine">Hello, {customer.name}</span>}
      <button
        type="button"
        className="nav-menu-toggle"
        aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={mobileMenuOpen}
        aria-controls="primary-navigation"
        onClick={() => setMobileMenuOpen(open => !open)}
      >
        <span/><span/><span/>
      </button>
      <div id="primary-navigation" className={'nav-links' + (mobileMenuOpen ? ' open' : '')}>
        <a href="#food" onClick={() => setMobileMenuOpen(false)}>Ofertat</a>
        <a href="#account" onClick={() => setMobileMenuOpen(false)}>Llogaria</a>
        <a href="#shop" onClick={() => setMobileMenuOpen(false)}>Për dyqanet</a>
        <a href="#admin" onClick={() => setMobileMenuOpen(false)}>Administrimi</a>
        <a href="/legal" onClick={() => setMobileMenuOpen(false)}>Kushtet</a>
      </div>
    </nav>
    <header><canvas ref={canvas} aria-hidden="true" /><h1>Më pak mbeturina.<br/>Më shumë vlerë.</h1><p>Ushqime, veshje dhe artikuj të tjerë me çmime të reduktuara — produkte që meritojnë një mundësi të dytë.</p><p className="pickup-announcement"><strong>Vetëm në Kosovë.</strong> Rezervimet bëhen online, ndërsa produktet tërhiqen fizikisht në dyqan.</p><a className="cta" href="#food">Shiko ofertat</a></header>
    <section className="steps reveal">{[['Dyqanet publikojnë', 'Bizneset publikojnë ushqime, veshje dhe artikuj që meritojnë një mundësi të dytë.'], ['Ju rezervoni', 'Zgjidhni ofertën dhe merrni kodin e rezervimit.'], ['Tërhiqni produktin', 'Paraqitni kodin dhe paguani drejtpërdrejt në dyqan.']].map(([t, d], i) => <div key={t}><i>{i + 1}</i><h3>{t}</h3><p>{d}</p></div>)}</section>
    <section id="account" className="reveal access-section customer-access"><h2>Llogaria juaj</h2><p className="access-intro">Rezervoni oferta dhe ndiqni tërheqjet tuaja.</p><div className="access-panel"><span className="access-kicker">KLIENTËT</span><Customer account={customer} onLogin={async account=>{setCustomer(account);if(account)await refreshReservations();else setReservations([]);}} /></div></section>
    <section id="food" className="reveal">
      {customer && <div className="reservations" aria-live="polite"><h2>Rezervimet tuaja</h2>{reservations.length===0&&<p className="fine">You have no reservations yet.</p>}
        {reservations.map(r => <article key={r.code}><h3>{r.title}</h3><p>{r.shop} · {r.address}, {r.city}</p><p><b>Kodi i tërheqjes: <span>{r.code}</span></b></p><p className="fine">{r.collected?'Collected':`Valid on ${new Intl.DateTimeFormat('en-GB',{timeZone:r.time_zone,dateStyle:'medium'}).format(new Date(new Date(r.expires_at).getTime()-1))} only — collect by 11:59 p.m. in the device's local time zone (${r.time_zone}).`}</p>{!r.collected && new Date(r.expires_at)>new Date() && <button type="button" className="cancel-reservation" disabled={!!cancelingReservation} onClick={()=>cancelReservation(r.code)}>{cancelingReservation===r.code?'Cancelling…':'Cancel reservation'}</button>}</article>)}
      </div>}
      <h2>Ofertat e disponueshme</h2><p className="pickup-reminder"><strong>Rezervimet janë për tërheqje fizike.</strong> Resqo nuk ofron dërgesë. Produktin duhet ta merrni në adresën e shfaqur të dyqanit.</p><p>Produkte të shpëtuara deri tani: {data.saved}</p>
      <button type="button" onClick={() => setListingsVisible(v => !v)} aria-expanded={listingsVisible} aria-controls="available-listings">{listingsVisible ? 'Hide all listings' : `Show all listings (${shown.length})`}</button>
      {listingsVisible && <>
        <div className="filters"><Dropdown label="Shteti" options={[[ 'XK', 'Kosovë' ]]} value="XK" onChange={() => {}} />
        <Dropdown label="Qyteti" options={[['', 'Të gjitha qytetet'], ...places.cities]} value={city} custom disabled={!country} onChange={setQyteti} /></div>
        <div id="available-listings" className="grid">{shown.map(l => <Card key={l.id} l={l} customer={!!customer} onReserved={refreshReservations} />)}</div>{!shown.length && <p>Nothing listed here right now.</p>}
      </>}
    </section>
    <section id="shop" className="reveal access-section shop-access"><h2>Për dyqanet</h2><p className="access-intro">Menaxhoni ofertat dhe tërheqjet e klientëve.</p><p className="shop-disclaimer"><strong>Important:</strong> Llogaritë e dyqaneve are for your business and authorised staff only. Do not share your login details. Credential sharing or misuse may result in immediate suspension, password reset and loss of access; fees for the affected access period are non-refundable to the fullest extent permitted by law. Read the <a href="/legal#shop-terms">Shop Partner Terms</a>.</p><div className="access-panel"><span className="access-kicker">PORTALI I DYQANIT</span><Shop /></div></section><section id="admin" className="reveal access-section admin-access"><h2>Administrimi</h2><p className="access-intro">Hapësirë e kufizuar për administratorët e Resqo.</p><div className="access-panel"><span className="access-kicker">PORTALI I ADMINISTRIMIT</span><Admin /></div></section>
    <footer><p>Keni biznes? Na shkruani në <a href="mailto:hoxhawebs@gmail.com">hoxhawebs@gmail.com</a> për të kërkuar llogari për dyqanin.</p><div className="footer-links"><a href="/legal#privacy">Privatësia</a><a href="/legal#terms">Kushtet</a><a href="/legal#shop-terms">Kushtet për dyqanet</a></div><small>© Resqo — Krijuar nga Olti Hoxha.</small><br/><small>Qyteti data from <a href="https://www.geonames.org">GeoNames</a>, CC BY 4.0.</small></footer></>;
}
createRoot(document.getElementById('root')!).render(<App />);

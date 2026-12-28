/* leaderboard.js — leaderboard data adapter, privacy rules and UI.
 * Backend names live ONLY in BACKEND below, so they are easy to change.
 * Uses sample data until config.js has supabaseUrl and supabaseAnonKey.
 */
export const BACKEND = {
  sdk: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm',
  view: 'leaderboard_public',
  rpc: { profile: 'upsert_leaderboard_profile', submit: 'submit_leaderboard_entry', consent: 'get_my_parental_consent', remove: 'delete_my_leaderboard_data' },
  consentFn: 'parent-consent',
  deleteFn: 'delete-account',
  submitEndpoint: '/api/leaderboard/submit',
  noCountry: 'Undisclosed',
  cols: {
    nickname: 'nickname', sport: 'sport', metric: 'metric', value: 'value', unit: 'unit', tie: 'tiebreak_value',
    age_group: 'age_group', region: 'region', state: 'state', country: 'country', created_at: 'created_at',
  },
};

// Keys, units and allowed ranges match leaderboard_metrics in the backend.
function sport(id, label, metric, unit, name, explain, range, sample, digits = 2) {
  return {
    id, label, metric, unit, name, explain, tiebreak: null, range, sample, digits,
    score(m) {
      const x = m && m.sports && m.sports[id];
      if (!x || x.value < range[0] || x.value > range[1]) return null;
      return { value: +x.value.toFixed(digits), tie: null };
    },
  };
}
export const SPORTS = {
  fencing: {
    label: 'Fencing', id: 'fencing', metric: 'lunge_distance_pct_height', unit: '%height', name: 'Lunge distance (% of height)',
    tiebreak: 'peak lunge speed (m/s)', range: [50, 250], sample: [55, 115], digits: 1,
    explain: 'The reach of your biggest lunge, from your back foot to your front foot or weapon hand, divided by your height. Ties go to the faster lunge.',
    score(m) { const f = m && m.fencing; return f && f.detected ? { value: +f.lungePct.toFixed(1), tie: +f.peakSpeed.toFixed(2) } : null; },
  },
  sprint: sport('sprint', 'Sprint', 'top_speed', 'm/s', 'Top speed (m/s)', 'Your fastest speed along your line of travel.', [2, 13], [5, 9]),
  vertical_jump: sport('vertical_jump', 'Vertical jump', 'jump_height', 'cm', 'Jump height (cm)', 'How far your hips rise above standing height in your best jump.', [10, 130], [25, 70], 1),
  pitching: sport('pitching', 'Baseball pitching', 'peak_hand_speed', 'm/s', 'Peak hand speed (m/s)', 'The fastest your throwing hand moves during the pitch.', [3, 25], [8, 18]),
  batting: sport('batting', 'Baseball batting', 'peak_hand_speed', 'm/s', 'Peak hand speed (m/s)', 'The fastest your hands move together through the swing.', [2, 20], [5, 12]),
  soccer: sport('soccer', 'Soccer', 'kick_foot_speed', 'm/s', 'Peak kicking-foot speed (m/s)', 'The fastest your kicking foot moves while your other foot is planted.', [3, 30], [8, 20]),
  squat: sport('squat', 'Squats', 'good_depth_reps_30s', 'reps', 'Good-depth reps in 30 s', 'Squats where your knees bend to 100° or less, counted over your best 30 seconds.', [1, 40], [10, 28], 0),
};

export const AGE_GROUPS = [['u13', 'Under 13'], ['13-17', '13–17'], ['18-39', '18–39'], ['40-59', '40–59'], ['60+', '60+']];
// Map the coach chat's age ids onto leaderboard ids.
export function toBoardAge(g) { return ({ under13: 'u13', '60plus': '60+' })[g] || (AGE_GROUPS.some(a => a[0] === g) ? g : ''); }

// Broad locations only. No GPS, no cities, no addresses.
export const LOCATIONS = {
  'United States': { California: ['West', 'Bay Area', 'Southern California'], Texas: ['South'], 'New York': ['Northeast'], Illinois: ['Midwest'], Washington: ['West'] },
  Canada: { Ontario: ['Central Canada'], 'British Columbia': ['Western Canada'] },
  'United Kingdom': { England: ['South East England', 'North West England'], Scotland: ['Scotland'] },
  France: { 'Île-de-France': ['Northern France'], 'Auvergne-Rhône-Alpes': ['Southeastern France'] },
  India: { Maharashtra: ['Western India'], Karnataka: ['Southern India'] },
  Japan: { Tokyo: ['Kanto'], Osaka: ['Kansai'] },
};

/* ---------- storage ---------- */
const PKEY = 'kinetic.privacy';
export function loadPrivacy() {
  const d = { optIn: false, nickname: '', shareLocation: false, country: '', state: '', region: '', ageGroup: '', parentEmailSent: false, parentalConsent: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem(PKEY) || '{}') }; } catch (e) { return d; }
}
export function savePrivacy(p) { try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch (e) {} }

/* ---------- nickname filter ---------- */
const BLOCKED = ['fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'cunt', 'piss', 'slut', 'whore', 'nigg', 'fag', 'retard', 'porn', 'sex', 'nazi', 'kill', 'hitler', 'rapist', 'admin', 'moderator', 'kinetic'];
const COMMON_NAMES = ['james', 'john', 'michael', 'david', 'maria', 'mary', 'sarah', 'emma', 'olivia', 'smith', 'johnson', 'garcia', 'shah', 'patel', 'kim', 'lee', 'chen', 'nguyen'];
export function checkNickname(raw) {
  const n = String(raw || '').trim();
  if (n.length < 3 || n.length > 20) return { ok: false, msg: 'Use 3–20 characters.' };
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-]*$/.test(n)) return { ok: false, msg: 'Use only letters, numbers, _ or - (no spaces).' };
  const flat = n.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/[_\-]/g, '');
  if (BLOCKED.some(w => flat.includes(w))) return { ok: false, msg: 'Please pick a kinder nickname.' };
  if (/\d{6,}/.test(n)) return { ok: false, msg: 'Don\'t include long numbers like a phone number.' };
  if (COMMON_NAMES.some(w => flat.includes(w))) return { ok: true, warn: 'That looks like a real name. A made-up nickname keeps you safer.' };
  return { ok: true };
}

/* ---------- providers ---------- */
function seeded(seed) { return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }; }
function mockRows() {
  const rnd = seeded(42);
  const A = ['Swift', 'Iron', 'Lunar', 'Rapid', 'Quiet', 'Bright', 'Storm', 'Cedar', 'Nova', 'Pixel', 'Echo', 'Amber'];
  const B = ['Fox', 'Blade', 'Comet', 'Otter', 'Falcon', 'Riposte', 'Lynx', 'Wave', 'Hawk', 'Dash'];
  const locs = [];
  for (const [c, sts] of Object.entries(LOCATIONS)) for (const [s, rs] of Object.entries(sts)) for (const r of rs) locs.push([c, s, r]);
  const rows = [];
  const ageK = { u13: 0.75, '13-17': 0.92, '18-39': 1, '40-59': 0.9, '60+': 0.78 };
  for (const sport of Object.keys(SPORTS)) {
    for (let i = 0; i < 90; i++) {
      const age = AGE_GROUPS[i % 5][0];
      const [country, state, region] = i % 3 === 0 ? locs[i % 2] : locs[Math.floor(rnd() * locs.length)];
      const k = ageK[age];
      const S = SPORTS[sport], [lo, hi] = S.sample;
      const value = +Math.min(S.range[1], Math.max(S.range[0], (lo + rnd() * (hi - lo)) * k)).toFixed(S.digits);
      const tie = sport === 'fencing' ? +(1.2 + rnd() * 2 * k).toFixed(2) : null;
      rows.push({ nickname: A[Math.floor(rnd() * A.length)] + B[Math.floor(rnd() * B.length)] + Math.floor(rnd() * 90 + 10), sport, metric: SPORTS[sport].metric, value, unit: SPORTS[sport].unit, tie, age_group: age, region, state, country, verified: rnd() > 0.15, created_at: new Date(Date.UTC(2026, 11, 1 + (i % 26))).toISOString() });
    }
  }
  return rows;
}
const MOCK = mockRows();

const mockProvider = {
  sample: true,
  async list(f) {
    let mine = [];
    try { mine = JSON.parse(localStorage.getItem('kinetic.myEntries') || '[]'); } catch (e) {}
    return MOCK.concat(mine.map(r => r.sport === 'running' ? { ...r, sport: 'sprint' } : r)).filter(r => r.sport === f.sport && (!f.age || r.age_group === f.age) && (f.scope === 'worldwide' || r[f.scope] === f.place));
  },
  async post(entry) {
    let mine = [];
    try { mine = JSON.parse(localStorage.getItem('kinetic.myEntries') || '[]'); } catch (e) {}
    mine = mine.filter(e => e.sport !== entry.sport).concat([{ ...entry, mine: true }]);
    localStorage.setItem('kinetic.myEntries', JSON.stringify(mine));
  },
};

// Supabase provider: matches the Kinetic leaderboard backend. Inactive until config.js has keys.
// Identity: no login. Each browser gets an anonymous Supabase user (created only when needed, e.g. posting).
// Scores are never written with submit_leaderboard_entry; the analysis backend verifies and submits them.
const ERRORS = {
  value_out_of_range: 'That score is outside the range this leaderboard accepts, so it wasn\'t posted.',
  tiebreak_out_of_range: 'The tiebreak value is outside the accepted range, so the score wasn\'t posted.',
  daily_limit_reached: 'You already posted a score for this sport today. Try again tomorrow.',
  not_opted_in: 'Turn on "Join the leaderboard" before posting.',
  nickname_taken: 'That nickname is taken. Please pick another one.',
  consent_rate_limited: 'Too many permission emails were sent. Please wait a while and try again.',
  profile_required: 'Save your nickname and age group first.',
  captcha_failed: 'The anti-bot check didn\'t pass. Please try again.',
};
export function friendlyError(code, fallback) { return ERRORS[code] || fallback || 'Something went wrong. Please try again.'; }

let turnstileLoad = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!turnstileLoad) turnstileLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => resolve(window.turnstile);
    s.onerror = () => { turnstileLoad = null; reject(new Error('Couldn\'t load the anti-bot check. Check your internet connection.')); };
    document.head.appendChild(s);
  });
  return turnstileLoad;
}
// Runs an invisible Turnstile check and returns its token.
async function turnstileToken(siteKey) {
  const ts = await loadTurnstile();
  const box = document.createElement('div');
  box.className = 'k-turnstile';
  (document.querySelector('.k-privacy') || document.body).appendChild(box);
  try {
    return await new Promise((resolve, reject) => {
      const id = ts.render(box, {
        sitekey: siteKey, appearance: 'interaction-only',
        callback: t => resolve(t),
        'error-callback': () => reject(new Error(ERRORS.captcha_failed)),
        'timeout-callback': () => reject(new Error(ERRORS.captcha_failed)),
      });
      setTimeout(() => reject(new Error(ERRORS.captcha_failed)), 60000);
      box.dataset.widget = id;
    });
  } finally { try { ts.remove(box.dataset.widget); } catch (e) {} box.remove(); }
}

function supabaseProvider(url, key) {
  let client = null, signingIn = null;
  const get = async () => client || (client = (await import(BACKEND.sdk)).createClient(url, key));
  const C = BACKEND.cols;
  const codeOf = (error) => (error && (error.context && error.context.code)) || (error && error.message) || '';
  const check = ({ data, error }) => { if (error) throw new Error(friendlyError(error.message, error.details || error.message)); return data; };
  // Reuse the saved session; otherwise create an anonymous one (with Turnstile if a site key is set).
  const session = async (create) => {
    const sb = await get();
    const { data } = await sb.auth.getSession();
    if (data.session) return data.session;
    if (!create) return null;
    if (!signingIn) signingIn = (async () => {
      const siteKey = (window.MOVECHAT_CONFIG || {}).turnstileSiteKey;
      const options = siteKey ? { captchaToken: await turnstileToken(siteKey) } : undefined;
      const res = await sb.auth.signInAnonymously(options ? { options } : undefined);
      if (res.error) throw new Error(/captcha/i.test(res.error.message || '') ? ERRORS.captcha_failed : 'Couldn\'t start your leaderboard session. Please try again.');
      return res.data.session;
    })().finally(() => { signingIn = null; });
    return signingIn;
  };
  const signedIn = async () => { await session(true); return get(); };
  const saveProfile = async (sb, p) => {
    const share = p.shareLocation && p.country;
    check(await sb.rpc(BACKEND.rpc.profile, { p_nickname: p.nickname.trim(), p_age_group: p.ageGroup, p_country: share ? p.country : BACKEND.noCountry, p_state: share ? p.state || null : null, p_region: share ? p.region || null : null, p_opted_in: !!p.optIn }));
  };
  return {
    sample: false,
    async list(f) {
      const S = SPORTS[f.sport];
      let q = (await get()).from(BACKEND.view).select(Object.values(C).join(',')).eq(C.sport, S.id).eq(C.metric, S.metric);
      if (f.age) q = q.eq(C.age_group, f.age);
      if (f.scope !== 'worldwide') q = q.eq(C[f.scope], f.place);
      const data = check(await q.order(C.value, { ascending: false }).limit(100));
      return data.map(r => ({ ...Object.fromEntries(Object.entries(C).map(([k, c]) => [k, r[c]])), verified: true }));
    },
    async post(entry) {
      if (!entry.jobId) throw new Error('Analyze a video first. Only scores from an analyzed clip can be posted.');
      const s = await session(true);
      const sb = await get();
      await saveProfile(sb, loadPrivacy());
      let res;
      try {
        res = await fetch(BACKEND.submitEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token },
          body: JSON.stringify({ job_id: entry.jobId }),
        });
      } catch (e) { throw new Error('Couldn\'t reach the Kinetic server. Double-click start.command and try again.'); }
      if (res.status === 404 || res.status === 405 || res.status === 501) throw new Error('Posting real scores is coming soon. Your clip was analyzed, but leaderboard posting isn\'t connected yet.');
      let data = {};
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) {
        const code = [data.code, data.error, data.message, data.detail && data.detail.code, data.detail].find(x => typeof x === 'string' && ERRORS[x]);
        throw new Error(friendlyError(code, res.status === 401 ? 'Your leaderboard session expired. Please try again.' : 'Couldn\'t post your score (' + res.status + ').'));
      }
      return data;
    },
    async hasSession() { return !!(await session(false)); },
    async consent(email) {
      const sb = await signedIn();
      await saveProfile(sb, loadPrivacy());
      const r = await sb.functions.invoke(BACKEND.consentFn, { body: { parent_email: email } });
      if (r.error) {
        let code = '';
        try { code = (await r.error.context.json()).error; } catch (e) {}
        throw new Error(friendlyError(code, 'Couldn\'t send the permission email. Please try again.'));
      }
      return r.data;
    },
    async consentStatus() { if (!(await session(false))) return null; const d = check(await (await get()).rpc(BACKEND.rpc.consent)); return d && d[0] ? d[0].status : null; },
    // Deletes the anonymous account (leaderboard rows cascade), then clears the local session.
    async remove() {
      const sb = await get();
      const s = await session(false);
      if (!s) return;
      const r = await sb.functions.invoke(BACKEND.deleteFn, { body: { confirm: 'DELETE' } });
      if (r.error) throw new Error('Couldn\'t delete your leaderboard account. Please try again.');
      await sb.auth.signOut({ scope: 'local' });
    },
  };
}

let live = null;
export function provider() {
  const cfg = window.MOVECHAT_CONFIG || {};
  return cfg.supabaseUrl && cfg.supabaseAnonKey ? (live || (live = supabaseProvider(cfg.supabaseUrl, cfg.supabaseAnonKey))) : mockProvider;
}

export function rank(rows) {
  return rows.slice().sort((a, b) => (b.value - a.value) || ((b.tie || 0) - (a.tie || 0)));
}

export function canPost(p) {
  if (!p.optIn) return { ok: false, msg: 'Turn on leaderboard participation to post a score.' };
  if (!p.ageGroup) return { ok: false, msg: 'Choose your age group first.' };
  if (p.ageGroup === 'u13' && !p.parentalConsent) return { ok: false, msg: 'A parent or guardian must confirm by email before you can post.' };
  const c = checkNickname(p.nickname);
  if (!c.ok) return c;
  return { ok: true };
}

export async function postScore(sport, score) {
  const p = loadPrivacy();
  const gate = canPost(p);
  if (!gate.ok) throw new Error(gate.msg);
  const S = SPORTS[sport];
  const share = p.shareLocation && p.country;
  await provider().post({
    nickname: p.nickname.trim(), sport, metric: S.metric, value: score.value, unit: S.unit, tie: score.tie,
    age_group: p.ageGroup, country: share ? p.country : null, state: share ? p.state || null : null, region: share ? p.region || null : null,
    verified: false, created_at: new Date().toISOString(),
    jobId: (window.MoveChatApp && window.MoveChatApp.state && window.MoveChatApp.state.jobId) || null,
  });
}

// Parental-consent email. Only a stub while the leaderboard runs on sample data.
export async function requestParentalConsent(email) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
  const prov = provider();
  if (!prov.sample) { await prov.consent(email); return { sent: true }; }
  return { sent: false, stub: true };
}

export function deleteMyData() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && (k.startsWith('kinetic.') || k.startsWith('movechat.'))) keys.push(k); }
  keys.forEach(k => localStorage.removeItem(k));
  return keys.length;
}
/* ---------- Google OAuth ---------- */
let authClient = null;
async function getAuthClient() {
  if (authClient) return authClient;
  const cfg = window.MOVECHAT_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  const { createClient } = await import(BACKEND.sdk);
  authClient = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  return authClient;
}

export async function signInWithGoogle() {
  const sb = await getAuthClient();
  if (!sb) throw new Error('Supabase keys are missing in config.js');
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  });
  if (error) throw new Error(error.message);
}

export async function signOutUser() {
  const sb = await getAuthClient();
  if (sb) await sb.auth.signOut();
  window.location.reload();
}

export async function watchAuthUI({ loginBtnId, logoutBtnId, labelId }) {
  const sb = await getAuthClient();
  if (!sb) return;
  sb.auth.onAuthStateChange((_event, session) => {
    const loginBtn = document.getElementById(loginBtnId);
    const logoutBtn = document.getElementById(logoutBtnId);
    const label = document.getElementById(labelId);
    const user = session && session.user;

    if (user && !user.is_anonymous) {
      const name = (user.user_metadata && user.user_metadata.full_name) || user.email || 'Signed in';
      if (label) label.textContent = name;
      if (loginBtn) loginBtn.hidden = true;
      if (logoutBtn) logoutBtn.hidden = false;
    } else {
      if (label) label.textContent = '';
      if (loginBtn) loginBtn.hidden = false;
      if (logoutBtn) logoutBtn.hidden = true;
    }
  });
}


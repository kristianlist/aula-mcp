/** The sign-in page, in Danish. One file, no build step, nothing loaded from elsewhere. */

const html = (s: string): string => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const STYLE = `
:root{color-scheme:light dark;--fg:#1d1d1f;--muted:#5b6470;--bg:#f4f5f7;--card:#fff;--line:#dfe3e8;--main:#19425f;--on:#fff;--ok:#117a3a;--bad:#b00020}
@media(prefers-color-scheme:dark){:root{--fg:#f2f3f5;--muted:#a5adb8;--bg:#101215;--card:#1b1e23;--line:#30353d;--main:#8fc1e3;--on:#0d1f2d;--ok:#5fd08a;--bad:#ff8a9a}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--fg);font:18px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:30rem;margin:0 auto;padding:1.25rem 1rem 3rem}
h1{font-size:1.5rem;line-height:1.25;margin:.5rem 0}
h2{font-size:1.2rem;margin:0 0 .5rem}
p{margin:.5rem 0}
.muted{color:var(--muted);font-size:1rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1.1rem;margin:1rem 0}
button,.button{display:block;width:100%;min-height:3.5rem;padding:.8rem 1rem;margin:.75rem 0 0;border:2px solid var(--main);border-radius:12px;background:var(--main);color:var(--on);font-family:inherit;font-size:1.15rem;font-weight:600;line-height:1.25;text-align:center;text-decoration:none;cursor:pointer}
button.second{background:transparent;color:var(--main)}
button:disabled{opacity:.55}
label{font-weight:600;display:block}
input,textarea{width:100%;min-height:3.25rem;margin-top:.4rem;padding:.7rem;border:2px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg);font:inherit}
:focus-visible{outline:3px solid var(--main);outline-offset:3px}
.qr{background:#fff;border-radius:12px;padding:.75rem;margin:1rem auto;max-width:20rem}
.qr svg{display:block;width:100%;height:auto}
ol{padding-left:1.4rem;margin:.5rem 0}
li{margin:.4rem 0}
.code{font-size:2.5rem;font-weight:700;letter-spacing:.2em;text-align:center}
.ok h2{color:var(--ok)}
.bad{color:var(--bad);font-weight:600}
`;

const shell = (title: string, body: string): string => `<!doctype html>
<html lang="da"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;

export function renderGone(): string {
  return shell(
    'Linket er udløbet',
    `<h1>Linket virker ikke mere</h1><div class="card"><p>Et link til Aula-login virker kun i 20 minutter.</p>
<p>Gå tilbage til chatten og spørg <strong>"Er der noget nyt i Aula?"</strong>, så får du et nyt.</p></div>`,
  );
}

export interface SignInPage {
  name: string;
  base: string;
  otherScreenQr: string;
  otherScreen: boolean;
  browserLogin: boolean;
  signedIn: boolean;
}

export function renderSignIn(p: SignInPage): string {
  const name = html(p.name);
  const start = p.signedIn ? 'done' : p.otherScreen ? 'user' : p.browserLogin ? 'choose' : 'other';
  const show = (id: string): string => (id === start ? '' : ' hidden');
  return shell(
    'Log ind i Aula',
    `<h1>Forbind ${name} med Aula</h1>
<p class="muted">Så kan ${name} spørge chatten om beskeder og skema. Chatten kan kun læse.</p>

<section id="choose" class="card"${show('choose')}>
  <h2>Hvad har du ved hånden?</h2>
  <button type="button" data-go="other">Jeg har en skærm mere</button>
  <p class="muted">En anden telefon, en tablet eller en computer. Det er det letteste.</p>
  <button type="button" class="second" data-go="phone">Jeg har kun denne telefon</button>
</section>

<section id="other" class="card"${show('other')}>
  <h2>Åbn siden på den anden skærm</h2>
  <p>Hold <strong>kameraet på den anden telefon</strong> hen over koden her, og åbn linket.</p>
  <div class="qr">${p.otherScreenQr}</div>
  <p>Fortsæt på den anden skærm. Behold <strong>din egen telefon</strong> i hånden: det er den med din MitID-app.</p>
  <p class="muted" id="waiting">Denne side skifter selv, når du er logget ind.</p>
  <button type="button" class="second" data-go="user">Den anden skærm er denne her</button>
  ${p.browserLogin ? '<button type="button" class="second" data-go="choose">Tilbage</button>' : ''}
</section>

<section id="user" class="card"${show('user')}>
  <h2>Skriv ${name}s bruger-ID til MitID</h2>
  <form id="user-form">
    <label for="username">Bruger-ID</label>
    <input id="username" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required>
    <p class="muted">Du finder det i MitID-appen under din profil. Du skal ikke skrive en adgangskode.</p>
    <button type="submit">Log ind</button>
  </form>
</section>

<section id="scan" class="card" aria-live="polite" hidden>
  <h2 id="scan-title">Åbn MitID-appen</h2>
  <p id="scan-text">Åbn MitID-appen på ${name}s telefon.</p>
  <div class="qr" id="mitid-qr" hidden></div>
  <p class="code" id="otp" hidden></p>
  <div id="identities"></div>
</section>

<section id="phone" class="card" hidden>
  <h2>Log ind på Aulas egen side</h2>
  <ol>
    <li>Tryk på <strong>Åbn Aula</strong>, og log ind med MitID, som du plejer.</li>
    <li>Når siden bagefter er tom eller beder dig åbne appen: kopiér adressen øverst i browseren.</li>
    <li>Kom tilbage hertil, og tryk på <strong>Indsæt</strong>.</li>
  </ol>
  <a class="button" id="open-aula" target="_blank" rel="noopener noreferrer" aria-disabled="true">Gør klar …</a>
  <button type="button" id="paste">Indsæt</button>
  <div id="paste-box" hidden><label for="paste-text">Sæt adressen ind her</label><textarea id="paste-text" rows="3"></textarea><button type="button" id="paste-send">Fortsæt</button></div>
  <button type="button" class="second" data-go="choose">Tilbage</button>
</section>

<section id="done" class="card ok" aria-live="polite"${show('done')}>
  <h2>Færdig</h2>
  <p>${name} er logget ind i Aula.</p>
  <p>Gå tilbage til chatten, og spørg for eksempel: <strong>"Er der noget nyt i Aula?"</strong></p>
  <p class="muted">Du kan lukke denne side.</p>
  <button type="button" class="second" id="sign-out">Log ud af Aula igen</button>
</section>

<p id="message" class="bad" role="alert" hidden></p>

<script>
(() => {
  const base = ${JSON.stringify(p.base)};
  const $ = (id) => document.getElementById(id);
  const parts = ['choose','other','user','scan','phone','done'];
  let source;
  const say = (t) => { $('message').textContent = t || ''; $('message').hidden = !t; };
  const go = (id) => {
    say('');
    for (const x of parts) $(x).hidden = x !== id;
    if (id === 'user') $('username').focus();
    if (id === 'phone') ready();
    window.scrollTo(0, 0);
  };
  const post = (path, data) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data || {}) });
  const WHY = {
    too_many: 'Der er prøvet for mange gange med dette link. Spørg "Er der noget nyt i Aula?" i chatten, så får du et nyt.',
    not_it: 'Det var ikke den rigtige adresse. Kopiér hele adressen fra den side, du endte på efter MitID.',
    old: 'Adressen er fra et tidligere forsøg. Tryk på "Åbn Aula" og log ind igen.',
    refused: 'Aula ville ikke godkende login. Tryk på "Åbn Aula" og prøv igen.',
  };
  const failed = async (res) => {
    if (res.status === 410) return location.reload();
    const d = await res.json().catch(() => ({}));
    if (d.error === 'done') return go('done');
    say(WHY[d.error] || 'Noget gik galt. Prøv igen.');
  };
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

  // --- QR code
  const scan = (title, text) => { $('scan-title').textContent = title; $('scan-text').textContent = text; };
  const only = (id) => { for (const x of ['mitid-qr', 'otp']) $(x).hidden = x !== id; };
  let frames = [], turn = 0;
  setInterval(() => { if (frames.length && !$('mitid-qr').hidden) $('mitid-qr').innerHTML = frames[turn++ % 2]; }, 1000);
  $('user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('username').value.trim();
    if (!username) return;
    const button = e.submitter || $('user-form').querySelector('button');
    button.disabled = true; say('');
    try {
      const res = await post('/mitid/login/start', { username });
      if (!res.ok) return failed(res);
      const { sessionId } = await res.json();
      scan('Åbn MitID-appen', 'Åbn MitID-appen på din egen telefon. Der kommer en kode her om lidt.');
      only(''); $('identities').replaceChildren(); go('scan');
      if (source) source.close();
      source = new EventSource(base + '/mitid/login/events?sessionId=' + encodeURIComponent(sessionId));
      const on = (name, fn) => source.addEventListener(name, (ev) => { if (ev.data !== undefined) fn(JSON.parse(ev.data)); });
      on('qr', (d) => { frames = [d.svg1, d.svg2]; $('mitid-qr').innerHTML = frames[0]; only('mitid-qr'); scan('Scan koden med MitID-appen', 'Koden skifter hele tiden. Det skal den.'); });
      on('otp', (d) => { $('otp').textContent = d.code; only('otp'); scan('Skriv koden i MitID-appen', ''); });
      on('verified', () => { only(''); scan('Godkend i MitID-appen', 'Kun lidt endnu.'); });
      on('identity', (d) => {
        only(''); scan('Hvem logger du ind som?', 'Vælg dig selv som privatperson.');
        $('identities').replaceChildren(...d.options.map((o) => {
          const b = document.createElement('button'); b.type = 'button'; b.textContent = o.name;
          b.addEventListener('click', async () => { $('identities').replaceChildren(); scan('Logger ind …', ''); await post('/mitid/login/identity?sessionId=' + encodeURIComponent(sessionId), { index: o.index }); });
          return b;
        }));
      });
      on('success', () => { source.close(); go('done'); });
      on('error', (d) => {
        source.close(); go('user');
        const busy = /parallel/i.test(d.message || '');
        say(busy ? 'MitID har allerede et login i gang. Vent et par minutter, og prøv så igen.' : 'Login lykkedes ikke. Se efter, om bruger-ID er rigtigt, og prøv igen.');
      });
    } catch { say('Der er ingen forbindelse. Prøv igen.'); }
    finally { button.disabled = false; }
  });

  // --- Aula's own page
  const ready = async () => {
    const link = $('open-aula');
    if (link.href) return;
    const res = await post('/browser').catch(() => null);
    if (!res) return say('Der er ingen forbindelse. Prøv igen.');
    if (!res.ok) return failed(res);
    link.href = (await res.json()).url; link.textContent = 'Åbn Aula'; link.removeAttribute('aria-disabled');
  };
  const send = async (text) => {
    say('');
    const res = await post('/paste', { text }).catch(() => null);
    if (!res) return say('Der er ingen forbindelse. Prøv igen.');
    if (res.ok) return go('done');
    if (res.status !== 400) { $('open-aula').removeAttribute('href'); ready(); }
    failed(res);
  };
  $('paste').addEventListener('click', async () => {
    try { await send(await navigator.clipboard.readText()); }
    catch { $('paste-box').hidden = false; $('paste-text').focus(); }
  });
  $('paste-send').addEventListener('click', () => send($('paste-text').value));

  $('sign-out').addEventListener('click', async () => {
    const res = await post('/sign-out').catch(() => null);
    if (res && res.ok) location.reload(); else say('Det lykkedes ikke. Prøv igen.');
  });

  // The phone that asked follows along while the other screen does the work.
  const watch = async () => {
    if (!$('done').hidden) return;
    try {
      const res = await fetch(base + '/state', { cache: 'no-store' });
      if (res.status === 410 && $('scan').hidden) return location.reload();
      if (res.ok && (await res.json()).done) return go('done');
    } catch {}
    setTimeout(watch, 3000);
  };
  setTimeout(watch, 3000);
})();
</script>`,
  );
}

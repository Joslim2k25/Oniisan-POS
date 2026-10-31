/*
 * Oniisan POS — store login gate.
 * Every staff device signs in once with the store account (Supabase Auth).
 * The session is remembered on the device, so cashiers only see their usual PIN screen.
 * Usage (right after the Supabase client is created):  OniisanAuthGate(sb);
 */
(function () {
  var STYLE =
    '#oa-gate{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;' +
    'background:#111;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:16px}' +
    '#oa-gate .oa-card{width:100%;max-width:360px;background:#fff;color:#1a1a1a;border-radius:14px;padding:28px 24px;' +
    'box-shadow:0 10px 40px rgba(0,0,0,.35)}' +
    '#oa-gate h1{font-size:20px;margin:0 0 4px}#oa-gate p{font-size:14px;color:#555;margin:0 0 18px;line-height:1.4}' +
    '#oa-gate label{display:block;font-size:13px;font-weight:600;margin:12px 0 6px}' +
    '#oa-gate input{width:100%;box-sizing:border-box;font-size:16px;padding:11px 12px;border:1px solid #ccc;border-radius:8px}' +
    '#oa-gate button{width:100%;margin-top:18px;font-size:16px;font-weight:700;padding:12px;border:0;border-radius:8px;' +
    'background:#e85d04;color:#fff;cursor:pointer}#oa-gate button:disabled{opacity:.6;cursor:default}' +
    '#oa-gate .oa-err{color:#b00020;font-size:13px;margin-top:12px;min-height:1em}' +
    '#oa-gate .oa-link{background:none;color:#555;font-weight:500;margin-top:10px;text-decoration:underline}';

  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html;
    return d.firstChild;
  }

  window.OniisanAuthGate = function (sb) {
    var style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    var gate = el('<div id="oa-gate"><div class="oa-card"><p>Loading…</p></div></div>');
    (document.body || document.documentElement).appendChild(gate);
    var card = gate.firstChild;

    function open() { gate.remove(); }

    function showLogin(msg) {
      card.innerHTML =
        '<h1>🍤 Store sign-in</h1>' +
        '<p>One-time sign-in for this device. Cashiers will still log in with their PIN after this.</p>' +
        '<form id="oa-form" autocomplete="on">' +
        '<label for="oa-email">Store email</label><input id="oa-email" type="email" autocomplete="username" required>' +
        '<label for="oa-pass">Password</label><input id="oa-pass" type="password" autocomplete="current-password" required>' +
        '<button id="oa-btn" type="submit">Sign in</button>' +
        '<div class="oa-err" id="oa-err"></div></form>';
      if (msg) card.querySelector('#oa-err').textContent = msg;
      card.querySelector('#oa-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        var btn = card.querySelector('#oa-btn'), err = card.querySelector('#oa-err');
        btn.disabled = true; btn.textContent = 'Signing in…'; err.textContent = '';
        var res = await sb.auth.signInWithPassword({
          email: card.querySelector('#oa-email').value.trim(),
          password: card.querySelector('#oa-pass').value
        });
        if (res.error) {
          btn.disabled = false; btn.textContent = 'Sign in';
          err.textContent = /invalid/i.test(res.error.message) ? 'Wrong email or password.' : res.error.message;
          return;
        }
        location.reload(); // restart the app with the signed-in session
      });
    }

    function showNotAllowed() {
      card.innerHTML =
        '<h1>Not authorized</h1><p>This account is signed in but is not set up as a store account. Ask the owner to add it.</p>' +
        '<button id="oa-out" type="button">Sign out</button>';
      card.querySelector('#oa-out').onclick = async function () { await sb.auth.signOut(); showLogin(); };
    }

    window.oniisanStoreSignOut = async function () {
      if (!confirm('Sign this device out of the store account?')) return;
      await sb.auth.signOut();
      location.reload();
    };

    (async function () {
      var s = await sb.auth.getSession();
      if (!s.data || !s.data.session) return showLogin();
      try {
        var r = await sb.rpc('is_staff');
        if (r.error || r.data === true) return open(); // offline/network error: don't lock the cashier out
        return showNotAllowed();
      } catch (e) {
        return open();
      }
    })();
  };
})();

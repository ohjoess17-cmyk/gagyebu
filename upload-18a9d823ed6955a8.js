/* 패스키(Face ID) 로그인. 비밀번호는 없고, 기기에 저장된 패스키로만 들어온다. */
(function () {
  'use strict';
  if (window.Auth) return; // 스크립트가 두 번 실행돼도 한 번만 준비한다
  const cfg = window.GAGYEBU_CONFIG;

  // 로그인은 이 폰에 남겨 둔다 (지호님이 고름, 2026-12-20). 앱을 닫았다 열어도 Face ID를 다시 묻지 않고,
  // 설정에서 로그아웃하면 지워져서 다음에 열 때 Face ID를 묻는다. 폰 저장소를 못 쓰면 앱이 떠 있는 동안만 기억한다.
  const memory = {};
  const storage = {
    getItem(k) {
      try {
        const kept = localStorage.getItem(k);
        if (kept !== null) return kept;
        // 예전 방식(앱이 떠 있는 동안만)으로 들어와 있던 로그인은 한 번 옮겨 준다
        const old = sessionStorage.getItem(k);
        if (old !== null) { localStorage.setItem(k, old); sessionStorage.removeItem(k); }
        return old;
      } catch (e) { return memory[k] ?? null; }
    },
    setItem(k, v) { try { localStorage.setItem(k, v); } catch (e) { memory[k] = v; } },
    removeItem(k) {
      try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (e) { /* 무시 */ }
      delete memory[k];
    },
  };
  const client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });

  const b64uToBuf = (s) => {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  };
  const bufToB64u = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  class AuthError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  async function call(action, body, accessToken) {
    let res;
    try {
      res = await fetch(`${cfg.supabaseUrl}/functions/v1/passkey`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.supabaseKey,
          Authorization: `Bearer ${accessToken || cfg.supabaseKey}`,
        },
        body: JSON.stringify({ action, ...(body || {}) }),
      });
    } catch (e) {
      throw new AuthError('network', '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new AuthError(data.error || 'error', data.message || '요청을 처리하지 못했어요.');
    return data;
  }

  function supported() {
    return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  }

  function explain(e) {
    if (e instanceof AuthError) return e;
    if (e && e.name === 'NotAllowedError') return new AuthError('cancelled', '취소됐어요. 다시 시도해 주세요.');
    if (e && e.name === 'InvalidStateError') return new AuthError('exists', '이 기기에는 이미 패스키가 등록돼 있어요. 로그인해 보세요.');
    if (e && e.name === 'SecurityError') return new AuthError('origin', '이 주소에서는 패스키를 쓸 수 없어요.');
    return new AuthError('error', (e && e.message) || '알 수 없는 오류가 났어요.');
  }

  function creationOptions(o) {
    return {
      ...o,
      challenge: b64uToBuf(o.challenge),
      user: { ...o.user, id: b64uToBuf(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
    };
  }
  function requestOptions(o) {
    return {
      ...o,
      challenge: b64uToBuf(o.challenge),
      allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
    };
  }
  function registrationJSON(cred) {
    const r = cred.response;
    return {
      id: cred.id,
      rawId: bufToB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: {
        clientDataJSON: bufToB64u(r.clientDataJSON),
        attestationObject: bufToB64u(r.attestationObject),
        transports: r.getTransports ? r.getTransports() : undefined,
      },
    };
  }
  function authenticationJSON(cred) {
    const r = cred.response;
    return {
      id: cred.id,
      rawId: bufToB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: {
        clientDataJSON: bufToB64u(r.clientDataJSON),
        authenticatorData: bufToB64u(r.authenticatorData),
        signature: bufToB64u(r.signature),
        userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined,
      },
    };
  }

  async function startSession(result) {
    const { error } = await client.auth.verifyOtp({ token_hash: result.token_hash, type: 'email' });
    if (error) throw new AuthError('session', '로그인을 마무리하지 못했어요. 다시 시도해 주세요.');
    try { localStorage.setItem('gagyebu.registered', '1'); } catch (e) { /* 무시 */ }
    return result.member_name;
  }

  /** 등록 코드로 이 기기에 패스키를 만들고 바로 로그인한다 */
  async function register(code, deviceName) {
    try {
      const start = await call('register-options', { code });
      const cred = await navigator.credentials.create({ publicKey: creationOptions(start.options) });
      if (!cred) throw new AuthError('cancelled', '취소됐어요. 다시 시도해 주세요.');
      const done = await call('register-verify', {
        challenge_id: start.challenge_id,
        credential: registrationJSON(cred),
        device_name: deviceName,
      });
      return await startSession(done);
    } catch (e) { throw explain(e); }
  }

  /**
   * 이 기기에 저장된 패스키로 로그인한다 (Face ID 확인).
   * 확인 창이 떠 있는 동안 또 부르면 새로 묻지 않고 같은 확인을 기다린다 (Face ID가 두 번 뜨지 않게).
   * via: 누가 시작했는지 ('auto' = 앱을 열 때, 'button' = 버튼)
   */
  let pendingLogin = null;
  function login(via) {
    if (pendingLogin) return pendingLogin;
    pendingLogin = doLogin(via === 'auto' ? 'auto' : 'button').finally(() => { pendingLogin = null; });
    return pendingLogin;
  }
  async function doLogin(via) {
    try {
      const start = await call('login-options', { via });
      const cred = await navigator.credentials.get({ publicKey: requestOptions(start.options) });
      if (!cred) throw new AuthError('cancelled', '취소됐어요. 다시 시도해 주세요.');
      const done = await call('login-verify', {
        challenge_id: start.challenge_id,
        credential: authenticationJSON(cred),
      });
      return await startSession(done);
    } catch (e) { throw explain(e); }
  }

  async function token() {
    const { data } = await client.auth.getSession();
    return data.session ? data.session.access_token : null;
  }
  async function createInvite(memberId) {
    return call('create-invite', { member_id: memberId }, await token());
  }
  async function deletePasskey(id) {
    return call('delete-passkey', { passkey_id: id }, await token());
  }
  async function createShortcutToken() {
    return call('create-shortcut-token', {}, await token());
  }
  async function deleteShortcutToken() {
    return call('delete-shortcut-token', {}, await token());
  }
  /** 단축어가 기록을 보낼 주소 */
  function recordUrl() {
    return `${cfg.supabaseUrl}/functions/v1/record`;
  }
  async function logout() {
    await client.auth.signOut({ scope: 'local' });
  }
  function everRegistered() {
    try { return localStorage.getItem('gagyebu.registered') === '1'; } catch (e) { return false; }
  }

  window.Auth = { client, supported, register, login, logout, createInvite, deletePasskey, createShortcutToken, deleteShortcutToken, recordUrl, everRegistered, AuthError };
})();

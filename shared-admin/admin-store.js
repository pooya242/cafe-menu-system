(function (global) {
  "use strict";

  var CHANNEL_NAME = "cafe_admin_channel_v2";
  var LEGACY_CHANNEL_NAME = "cafe_admin_channel";
  var DEFAULT_PIN = "1234";
  var PBKDF2_ITERATIONS = 25000;
  var PBKDF2_KEY_BYTES = 32;
  var REMEMBER_TTL_MS = 24 * 60 * 60 * 1000;

  var SHARED_IMAGES = [
    "affogato.jpg", "americano.jpg", "avocado-toast.jpg", "bg-hero-cafe.jpg", "bg-hero-patisserie.jpg",
    "black-tea.jpg", "burger.jpg", "cappuccino.jpg", "caramel-macchiato.jpg", "carrot-cake.jpg",
    "cheesecake.jpg", "chocolate-cake.jpg", "cold-brew.jpg", "cookie.jpg", "cortado.jpg",
    "croissant.jpg", "english-breakfast.jpg", "espresso.jpg", "frappe.jpg", "french-press.jpg",
    "fried-egg.jpg", "fries-snack.jpg", "green-tea.jpg", "herbal-tea.jpg", "hot-chocolate.jpg",
    "ice-cream.jpg", "iced-americano.jpg", "iced-latte.jpg", "iced-mocha.jpg", "iranian-breakfast.jpg",
    "latte.jpg", "lemonade.jpg", "masala-chai.jpg", "matcha-latte.jpg", "milkshake-chocolate.jpg",
    "milkshake-vanilla.jpg", "mocha.jpg", "mochi-dessert.jpg", "mocktail.jpg", "mojito.jpg",
    "omelette.jpg", "pasta.jpg", "persian-kebab.jpg", "persian-rice.jpg", "pizza.jpg",
    "pour-over.jpg", "salad-caesar.jpg", "sandwich.jpg", "smoothie-berry.jpg", "smoothie-tropical.jpg",
    "soda.jpg", "soup.jpg", "sourdough-bread.jpg", "steak-plate.jpg", "tart-pastry.jpg",
    "tiramisu.jpg", "turkish-coffee.jpg", "waffle.jpg", "warm-milk.jpg"
  ];

  var listeners = [];
  var channel = null;
  var legacyChannel = null;
  var initPromises = {};
  var authMetaCache = {};
  var securityMetaCache = {};
  var hamiPublicCache = {};
  var sseSources = {};

  function isServerMode() {
    if (global.CAFE_FORCE_LOCAL_ONLY) return false;
    if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.serverMode) return true;
    try {
      return Boolean(global.location && /^https?:$/i.test(global.location.protocol));
    } catch (e) {
      return false;
    }
  }

  function getApiBase() {
    if (global.__CAFE_SERVER_BOOT__ && typeof global.__CAFE_SERVER_BOOT__.apiBase === "string") {
      return global.__CAFE_SERVER_BOOT__.apiBase;
    }
    return "";
  }

  function hamiPublicKey(cafeId) {
    return "cafe_hami_pub_" + String(cafeId || "default") + "_v1";
  }

  function adminTokKey(cafeId) {
    return "cafe_admin_srv_tok_" + String(cafeId || "default") + "_v2";
  }

  function getAdminToken(cafeId) {
    var s = safeGet(sessionStorage, adminTokKey(cafeId), null);
    if (s && s.token) {
      if (!s.expiresAt || Number(s.expiresAt) > Date.now()) return String(s.token);
      safeRemove(sessionStorage, adminTokKey(cafeId));
    }
    var d = safeGet(localStorage, adminTokKey(cafeId), null);
    if (d && d.token && (!d.expiresAt || Number(d.expiresAt) > Date.now())) {
      safeSet(sessionStorage, adminTokKey(cafeId), d);
      return String(d.token);
    }
    return "";
  }

  function setAdminToken(cafeId, token, expiresAt, rememberDevice) {
    var rec = { token: String(token || ""), expiresAt: Number(expiresAt || 0) };
    safeSet(sessionStorage, adminTokKey(cafeId), rec);
    if (rememberDevice) {
      safeSet(localStorage, adminTokKey(cafeId), rec);
    } else {
      safeRemove(localStorage, adminTokKey(cafeId));
    }
  }

  function clearAdminToken(cafeId) {
    safeRemove(sessionStorage, adminTokKey(cafeId));
    safeRemove(localStorage, adminTokKey(cafeId));
  }

  function apiFetch(path, opts, authCafeId) {
    if (typeof global.fetch !== "function") {
      return Promise.reject(new Error("fetch unavailable"));
    }
    var options = Object.assign({ method: "GET" }, opts || {});
    var headers = Object.assign({ Accept: "application/json" }, options.headers || {});
    if (options.body !== undefined && typeof options.body !== "string") {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }
    if (authCafeId) {
      var tok = getAdminToken(authCafeId);
      if (tok) headers["X-Admin-Token"] = tok;
    }
    options.headers = headers;
    return global
      .fetch(getApiBase() + path, options)
      .then(function (resp) {
        return resp
          .text()
          .then(function (txt) {
            var data = {};
            try {
              data = txt ? JSON.parse(txt) : {};
            } catch (e) {
              data = { ok: false, error: txt };
            }
            if (resp.status === 401 && authCafeId) {
              clearAdminToken(authCafeId);
              notifyLocal(authCafeId, { type: "auth-expired", cafeId: authCafeId });
            }
            if (!resp.ok && data && data.ok === undefined) {
              data.ok = false;
              data.error = data.detail || data.error || ("HTTP " + resp.status);
            }
            data._httpStatus = resp.status;
            return data;
          });
      });
  }

  function getHamiPublic(cafeId) {
    if (hamiPublicCache[cafeId]) return hamiPublicCache[cafeId];
    var cached = safeGet(localStorage, hamiPublicKey(cafeId), null);
    if (cached && typeof cached === "object") {
      hamiPublicCache[cafeId] = cached;
      return cached;
    }
    return {
      enabled: false,
      mode: "mock",
      modeLabel: "آفلاین",
      taxRatePercent: 0,
      serviceChargePercent: 0,
      packagingFee: 0,
      deliveryFee: 0,
      requirePhoneForDelivery: true,
    };
  }

  function setHamiPublic(cafeId, pub) {
    if (!pub || typeof pub !== "object") return;
    hamiPublicCache[cafeId] = pub;
    safeSet(localStorage, hamiPublicKey(cafeId), pub);
  }

  // Immediate synchronous hydration from server-injected boot object (zero flicker!)
  (function hydrateBoot() {
    var boot = global.__CAFE_SERVER_BOOT__;
    if (!boot || !boot.cafeId) return;
    try {
      if (boot.config && typeof boot.config === "object") {
        var norm = normalizeConfig(boot.config);
        localStorage.setItem(configKey(boot.cafeId), JSON.stringify(norm));
      }
      if (boot.hamiPublic && typeof boot.hamiPublic === "object") {
        setHamiPublic(boot.cafeId, boot.hamiPublic);
      }
    } catch (e) {
      // ignore storage quota errors on private tabs
    }
  })();

  function openBc(name) {
    try {
      if (typeof BroadcastChannel === "function") {
        var ch = new BroadcastChannel(name);
        ch.addEventListener("message", function (evt) {
          if (evt && evt.data && evt.data.type === "config-updated") {
            notifyLocal(evt.data.cafeId, evt.data);
          }
        });
        return ch;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  channel = openBc(CHANNEL_NAME);
  legacyChannel = openBc(LEGACY_CHANNEL_NAME);

  function configKey(cafeId) {
    return "cafe_admin_config_" + String(cafeId || "default") + "_v2";
  }

  function legacyConfigKey(cafeId) {
    return "cafe_admin_config_" + String(cafeId || "default") + "_v1";
  }

  function authKey(cafeId) {
    return "cafe_admin_auth_" + String(cafeId || "default") + "_v2";
  }

  function legacyAuthKey(cafeId) {
    return "cafe_admin_auth_" + String(cafeId || "default") + "_v1";
  }

  function sessionKey(cafeId) {
    return "cafe_admin_sess_" + String(cafeId || "default") + "_v2";
  }

  function legacySessionKey(cafeId) {
    return "cafe_admin_session_" + String(cafeId || "default") + "_v1";
  }

  function deviceTokenKey(cafeId) {
    return "cafe_admin_dev_" + String(cafeId || "default") + "_v2";
  }

  function safeGet(store, key, fallback) {
    try {
      var raw = store.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function safeSet(store, key, val) {
    try {
      store.setItem(key, JSON.stringify(val));
      return true;
    } catch (e) {
      return false;
    }
  }

  function safeRemove(store, key) {
    try {
      store.removeItem(key);
    } catch (e) {
      // ignore
    }
  }

  function normalizeDigits(str) {
    return String(str || "")
      .replace(/[۰-۹]/g, function (d) {
        return String.fromCharCode(d.charCodeAt(0) - 1728);
      })
      .replace(/[٠-٩]/g, function (d) {
        return String.fromCharCode(d.charCodeAt(0) - 1584);
      });
  }

  /* ========= Cryptographic Primitives (Web Crypto + Bit-Identical Pure-JS Fallback) ========= */

  function utf8ToBytes(str) {
    var s = String(str || "");
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(s);
    }
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0xd800 || code >= 0xe000) {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      } else {
        i++;
        code = 0x10000 + (((code & 0x3ff) << 10) | (s.charCodeAt(i) & 0x3ff));
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      }
    }
    return new Uint8Array(out);
  }

  function bytesToHex(bytes) {
    var hex = "";
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i] & 0xff;
      hex += (b < 16 ? "0" : "") + b.toString(16);
    }
    return hex;
  }

  function hexToBytes(hex) {
    var clean = String(hex || "").replace(/[^0-9a-f]/gi, "");
    var len = Math.floor(clean.length / 2);
    var out = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      out[i] = parseInt(clean.substr(i * 2, 2), 16) || 0;
    }
    return out;
  }

  function randomBytes(len) {
    var arr = new Uint8Array(len);
    if (global.crypto && typeof global.crypto.getRandomValues === "function") {
      global.crypto.getRandomValues(arr);
      return arr;
    }
    for (var i = 0; i < len; i++) {
      arr[i] = Math.floor(Math.random() * 256);
    }
    return arr;
  }

  function randomHex(byteLen) {
    return bytesToHex(randomBytes(byteLen || 16));
  }

  function timingSafeEqual(a, b) {
    var sa = String(a || "");
    var sb = String(b || "");
    var len = Math.max(sa.length, sb.length);
    var diff = sa.length ^ sb.length;
    for (var i = 0; i < len; i++) {
      var ca = i < sa.length ? sa.charCodeAt(i) : 0;
      var cb = i < sb.length ? sb.charCodeAt(i) : 0;
      diff |= ca ^ cb;
    }
    return diff === 0;
  }

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256BytesPure(msgBytes) {
    var msgLen = msgBytes.length;
    var bitLenHi = Math.floor(msgLen / 0x20000000);
    var bitLenLo = (msgLen << 3) >>> 0;
    var paddedLen = ((msgLen + 9 + 63) >> 6) << 6;
    var padded = new Uint8Array(paddedLen);
    padded.set(msgBytes, 0);
    padded[msgLen] = 0x80;
    padded[paddedLen - 8] = (bitLenHi >>> 24) & 0xff;
    padded[paddedLen - 7] = (bitLenHi >>> 16) & 0xff;
    padded[paddedLen - 6] = (bitLenHi >>> 8) & 0xff;
    padded[paddedLen - 5] = bitLenHi & 0xff;
    padded[paddedLen - 4] = (bitLenLo >>> 24) & 0xff;
    padded[paddedLen - 3] = (bitLenLo >>> 16) & 0xff;
    padded[paddedLen - 2] = (bitLenLo >>> 8) & 0xff;
    padded[paddedLen - 1] = bitLenLo & 0xff;

    var h0 = 0x6a09e667;
    var h1 = 0xbb67ae85;
    var h2 = 0x3c6ef372;
    var h3 = 0xa54ff53a;
    var h4 = 0x510e527f;
    var h5 = 0x9b05688c;
    var h6 = 0x1f83d9ab;
    var h7 = 0x5be0cd19;

    var w = new Int32Array(64);
    for (var offset = 0; offset < paddedLen; offset += 64) {
      for (var i = 0; i < 16; i++) {
        var j = offset + i * 4;
        w[i] = (padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3];
      }
      for (var i2 = 16; i2 < 64; i2++) {
        var s0 = ((w[i2 - 15] >>> 7) | (w[i2 - 15] << 25)) ^ ((w[i2 - 15] >>> 18) | (w[i2 - 15] << 14)) ^ (w[i2 - 15] >>> 3);
        var s1 = ((w[i2 - 2] >>> 17) | (w[i2 - 2] << 15)) ^ ((w[i2 - 2] >>> 19) | (w[i2 - 2] << 13)) ^ (w[i2 - 2] >>> 10);
        w[i2] = (w[i2 - 16] + s0 + w[i2 - 7] + s1) | 0;
      }

      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var r = 0; r < 64; r++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ ((~e) & g);
        var temp1 = (h + S1 + ch + SHA256_K[r] + w[r]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) | 0;

        h = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }

      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
      h5 = (h5 + f) | 0;
      h6 = (h6 + g) | 0;
      h7 = (h7 + h) | 0;
    }

    var words = [h0, h1, h2, h3, h4, h5, h6, h7];
    var out = new Uint8Array(32);
    for (var k = 0; k < 8; k++) {
      out[k * 4] = (words[k] >>> 24) & 0xff;
      out[k * 4 + 1] = (words[k] >>> 16) & 0xff;
      out[k * 4 + 2] = (words[k] >>> 8) & 0xff;
      out[k * 4 + 3] = words[k] & 0xff;
    }
    return out;
  }

  function sha256HexSync(str) {
    return bytesToHex(sha256BytesPure(utf8ToBytes(str)));
  }

  function prepareHmacKey(keyBytes) {
    var k = keyBytes.length > 64 ? sha256BytesPure(keyBytes) : keyBytes;
    var ipad = new Uint8Array(64);
    var opad = new Uint8Array(64);
    for (var i = 0; i < 64; i++) {
      var b = i < k.length ? k[i] : 0;
      ipad[i] = b ^ 0x36;
      opad[i] = b ^ 0x5c;
    }
    return { ipad: ipad, opad: opad };
  }

  function hmacSha256WithPads(pads, dataBytes) {
    var inner = new Uint8Array(64 + dataBytes.length);
    inner.set(pads.ipad, 0);
    inner.set(dataBytes, 64);
    var innerHash = sha256BytesPure(inner);
    var outer = new Uint8Array(96);
    outer.set(pads.opad, 0);
    outer.set(innerHash, 64);
    return sha256BytesPure(outer);
  }

  function pbkdf2Sha256PureHex(pinStr, saltHex, iterations, dkLen) {
    var pwdBytes = utf8ToBytes(pinStr);
    var saltBytes = hexToBytes(saltHex);
    var pads = prepareHmacKey(pwdBytes);
    var blocks = Math.ceil(dkLen / 32);
    var dk = new Uint8Array(blocks * 32);

    for (var blockIndex = 1; blockIndex <= blocks; blockIndex++) {
      var seed = new Uint8Array(saltBytes.length + 4);
      seed.set(saltBytes, 0);
      seed[saltBytes.length] = (blockIndex >>> 24) & 0xff;
      seed[saltBytes.length + 1] = (blockIndex >>> 16) & 0xff;
      seed[saltBytes.length + 2] = (blockIndex >>> 8) & 0xff;
      seed[saltBytes.length + 3] = blockIndex & 0xff;

      var u = hmacSha256WithPads(pads, seed);
      var t = new Uint8Array(u);
      for (var iter = 2; iter <= iterations; iter++) {
        u = hmacSha256WithPads(pads, u);
        for (var j = 0; j < 32; j++) {
          t[j] ^= u[j];
        }
      }
      dk.set(t, (blockIndex - 1) * 32);
    }

    return bytesToHex(dk.subarray(0, dkLen));
  }

  function derivePinHash(pinStr, saltHex, iterations) {
    var clean = normalizeDigits(pinStr).trim();
    var iter = iterations || PBKDF2_ITERATIONS;
    var subtle = global.crypto && global.crypto.subtle;
    if (subtle && typeof subtle.importKey === "function" && typeof subtle.deriveBits === "function") {
      return subtle
        .importKey("raw", utf8ToBytes(clean), "PBKDF2", false, ["deriveBits"])
        .then(function (keyMat) {
          return subtle.deriveBits(
            {
              name: "PBKDF2",
              hash: "SHA-256",
              salt: hexToBytes(saltHex),
              iterations: iter,
            },
            keyMat,
            PBKDF2_KEY_BYTES * 8
          );
        })
        .then(function (buf) {
          return bytesToHex(new Uint8Array(buf));
        })
        .catch(function () {
          return pbkdf2Sha256PureHex(clean, saltHex, iter, PBKDF2_KEY_BYTES);
        });
    }
    return Promise.resolve(pbkdf2Sha256PureHex(clean, saltHex, iter, PBKDF2_KEY_BYTES));
  }

  /* ========= Config Store (v2 with automatic v1 migration) ========= */

  function emptyConfig() {
    return {
      v: 2,
      info: {},
      appearance: {},
      ordering: { enabled: true },
      categoryOverrides: {},
      customCategories: [],
      itemOverrides: {},
      customItems: [],
      updatedAt: null,
    };
  }

  function normalizeConfig(raw) {
    var base = emptyConfig();
    if (!raw || typeof raw !== "object") return base;
    if (raw.info && typeof raw.info === "object") base.info = Object.assign({}, raw.info);
    if (raw.appearance && typeof raw.appearance === "object") base.appearance = Object.assign({}, raw.appearance);
    if (raw.ordering && typeof raw.ordering === "object") {
      base.ordering = { enabled: raw.ordering.enabled !== false };
    }
    if (raw.categoryOverrides && typeof raw.categoryOverrides === "object") {
      base.categoryOverrides = Object.assign({}, raw.categoryOverrides);
    }
    if (Array.isArray(raw.customCategories)) base.customCategories = raw.customCategories.slice();
    if (raw.itemOverrides && typeof raw.itemOverrides === "object") {
      base.itemOverrides = Object.assign({}, raw.itemOverrides);
    }
    if (Array.isArray(raw.customItems)) base.customItems = raw.customItems.slice();
    base.updatedAt = raw.updatedAt || null;
    return base;
  }

  function load(cafeId) {
    var boot = global.__CAFE_SERVER_BOOT__;
    if (boot && boot.cafeId === cafeId && boot.config && typeof boot.config === "object") {
      return normalizeConfig(boot.config);
    }
    var v2 = safeGet(localStorage, configKey(cafeId), null);
    if (v2 && typeof v2 === "object") {
      return normalizeConfig(v2);
    }
    var v1 = safeGet(localStorage, legacyConfigKey(cafeId), null);
    if (v1 && typeof v1 === "object") {
      var migrated = normalizeConfig(v1);
      safeSet(localStorage, configKey(cafeId), migrated);
      return migrated;
    }
    return emptyConfig();
  }

  function syncConfigFromServer(cafeId) {
    if (!isServerMode()) return Promise.resolve({ ok: true, config: load(cafeId), hamiPublic: getHamiPublic(cafeId) });
    return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/config")
      .then(function (res) {
        if (res && res.ok && res.config) {
          var norm = normalizeConfig(res.config);
          safeSet(localStorage, configKey(cafeId), norm);
          if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId) {
            global.__CAFE_SERVER_BOOT__.config = norm;
          }
          if (res.hamiPublic) {
            setHamiPublic(cafeId, res.hamiPublic);
            if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId) {
              global.__CAFE_SERVER_BOOT__.hamiPublic = res.hamiPublic;
            }
          }
          return { ok: true, config: norm, hamiPublic: getHamiPublic(cafeId) };
        }
        return { ok: false, config: load(cafeId), hamiPublic: getHamiPublic(cafeId) };
      })
      .catch(function () {
        return { ok: false, config: load(cafeId), hamiPublic: getHamiPublic(cafeId) };
      });
  }

  function broadcast(cafeId, meta) {
    var payload = {
      type: "config-updated",
      cafeId: String(cafeId || ""),
      ts: Date.now(),
      action: meta && meta.action ? meta.action : "save",
    };
    if (channel) {
      try {
        channel.postMessage(payload);
      } catch (e) {
        // ignore channel errors
      }
    }
    if (legacyChannel) {
      try {
        legacyChannel.postMessage(payload);
      } catch (e) {
        // ignore
      }
    }
    notifyLocal(payload.cafeId, payload);
  }

  function notifyLocal(cafeId, payload) {
    var snap = listeners.slice();
    for (var i = 0; i < snap.length; i++) {
      var item = snap[i];
      if (item.cafeId === "*" || item.cafeId === cafeId) {
        try {
          item.cb(load(cafeId), payload);
        } catch (e) {
          // isolate subscriber failures
        }
      }
    }
  }

  function save(cafeId, cfg) {
    var normalized = normalizeConfig(cfg);
    normalized.updatedAt = new Date().toISOString();
    var ok = safeSet(localStorage, configKey(cafeId), normalized);
    if (!ok) return null;
    safeRemove(localStorage, legacyConfigKey(cafeId));
    if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId) {
      global.__CAFE_SERVER_BOOT__.config = normalized;
    }
    broadcast(cafeId, { action: "save" });
    if (isServerMode() && getAdminToken(cafeId)) {
      saveAsync(cafeId, normalized, true).catch(function () {});
    }
    return normalized;
  }

  function saveAsync(cafeId, cfg, skipLocalBroadcast) {
    var normalized = normalizeConfig(cfg);
    normalized.updatedAt = normalized.updatedAt || new Date().toISOString();
    safeSet(localStorage, configKey(cafeId), normalized);
    safeRemove(localStorage, legacyConfigKey(cafeId));
    if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId) {
      global.__CAFE_SERVER_BOOT__.config = normalized;
    }
    if (!skipLocalBroadcast) {
      broadcast(cafeId, { action: "save" });
    }
    if (!isServerMode()) {
      return Promise.resolve({ ok: true, config: normalized, syncSummary: { skipped: true } });
    }
    return apiFetch(
      "/api/sites/" + encodeURIComponent(cafeId) + "/config",
      { method: "PUT", body: { config: normalized } },
      cafeId
    ).then(function (res) {
      if (res && res.ok && res.config) {
        var srvCfg = normalizeConfig(res.config);
        safeSet(localStorage, configKey(cafeId), srvCfg);
        if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId) {
          global.__CAFE_SERVER_BOOT__.config = srvCfg;
        }
        if (res.syncSummary) {
          notifyLocal(cafeId, { type: "hami-sync-result", cafeId: cafeId, syncSummary: res.syncSummary });
        }
        return { ok: true, config: srvCfg, syncSummary: res.syncSummary };
      }
      return { ok: false, error: (res && res.error) || "خطا در ذخیره روی سرور" };
    });
  }

  function reset(cafeId) {
    safeRemove(localStorage, configKey(cafeId));
    safeRemove(localStorage, legacyConfigKey(cafeId));
    var empty = emptyConfig();
    if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId) {
      global.__CAFE_SERVER_BOOT__.config = empty;
    }
    broadcast(cafeId, { action: "reset" });
    if (isServerMode() && getAdminToken(cafeId)) {
      apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/config/reset", { method: "POST" }, cafeId).catch(function () {});
    }
    return empty;
  }

  /* ========= Auth & Security Management ========= */

  function readRawAuth(cafeId) {
    return safeGet(localStorage, authKey(cafeId), null);
  }

  function writeRawAuth(cafeId, rec) {
    safeSet(localStorage, authKey(cafeId), rec);
  }

  function appendAuditEvent(rec, eventType, detail) {
    rec.auditLog = Array.isArray(rec.auditLog) ? rec.auditLog : [];
    rec.auditLog.unshift({
      ts: new Date().toISOString(),
      type: String(eventType || "event"),
      detail: String(detail || ""),
    });
    if (rec.auditLog.length > 40) {
      rec.auditLog.length = 40;
    }
  }

  function ensureAuthInitialized(cafeId) {
    if (isServerMode()) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/admin/auth-meta")
        .then(function (res) {
          if (res && res.ok) {
            authMetaCache[cafeId] = Object.assign({ fetchedAt: Date.now() }, res);
          }
          return authMetaCache[cafeId] || { isDefault: false, autoLockMinutes: 60, lockStatus: { locked: false, remainingSec: 0, failedAttempts: 0 } };
        })
        .catch(function () {
          return authMetaCache[cafeId] || { isDefault: false, autoLockMinutes: 60, lockStatus: { locked: false, remainingSec: 0, failedAttempts: 0 } };
        });
    }
    var existing = readRawAuth(cafeId);
    if (existing && existing.v === 2 && existing.salt && existing.hash) {
      return Promise.resolve(existing);
    }
    if (initPromises[cafeId]) {
      return initPromises[cafeId];
    }

    var legacy = safeGet(localStorage, legacyAuthKey(cafeId), null);
    var initialPin = legacy && legacy.pin ? normalizeDigits(legacy.pin).trim() : DEFAULT_PIN;
    if (!initialPin) initialPin = DEFAULT_PIN;
    var isDef = initialPin === DEFAULT_PIN;
    var salt = randomHex(16);

    initPromises[cafeId] = derivePinHash(initialPin, salt, PBKDF2_ITERATIONS).then(function (hashHex) {
      var rec = {
        v: 2,
        alg: "pbkdf2-sha256",
        iter: PBKDF2_ITERATIONS,
        salt: salt,
        hash: hashHex,
        isDefault: isDef,
        changedAt: new Date().toISOString(),
        failedAttempts: 0,
        lockUntil: 0,
        autoLockMinutes: 60,
        rememberTokenHash: "",
        rememberExpiresAt: 0,
        activeSessionHash: "",
        auditLog: [],
      };
      if (legacy) {
        appendAuditEvent(rec, "auth_migrated", "ارتقای رمز ورود قدیمی به رمزنگاری PBKDF2");
        safeRemove(localStorage, legacyAuthKey(cafeId));
        safeRemove(sessionStorage, legacySessionKey(cafeId));
      }
      writeRawAuth(cafeId, rec);
      delete initPromises[cafeId];
      return rec;
    });
    return initPromises[cafeId];
  }

  function getLockStatus(cafeId) {
    if (isServerMode()) {
      var m = authMetaCache[cafeId];
      if (!m || !m.lockStatus) return { locked: false, remainingSec: 0, failedAttempts: 0 };
      var ls = m.lockStatus;
      if (ls.locked && ls.remainingSec > 0 && m.fetchedAt) {
        var elapsed = Math.floor((Date.now() - m.fetchedAt) / 1000);
        var rem = Math.max(0, Number(ls.remainingSec) - elapsed);
        return { locked: rem > 0, remainingSec: rem, failedAttempts: Number(ls.failedAttempts) || 0 };
      }
      return { locked: Boolean(ls.locked), remainingSec: Number(ls.remainingSec) || 0, failedAttempts: Number(ls.failedAttempts) || 0 };
    }
    var rec = readRawAuth(cafeId);
    if (!rec) return { locked: false, remainingSec: 0, failedAttempts: 0 };
    var now = Date.now();
    var lockUntil = Number(rec.lockUntil) || 0;
    if (lockUntil > now) {
      return {
        locked: true,
        remainingSec: Math.ceil((lockUntil - now) / 1000),
        failedAttempts: Number(rec.failedAttempts) || 0,
      };
    }
    return {
      locked: false,
      remainingSec: 0,
      failedAttempts: Number(rec.failedAttempts) || 0,
    };
  }

  function isDefaultPin(cafeId) {
    if (isServerMode()) {
      var m = authMetaCache[cafeId];
      if (m && m.isDefault !== undefined) return Boolean(m.isDefault);
      return false;
    }
    var rec = readRawAuth(cafeId);
    if (!rec) {
      var legacy = safeGet(localStorage, legacyAuthKey(cafeId), null);
      if (legacy && legacy.pin) return String(legacy.pin) === DEFAULT_PIN;
      return true;
    }
    return Boolean(rec.isDefault);
  }

  function issueSession(cafeId, rec, rememberDevice) {
    var tok = randomHex(32);
    var now = Date.now();
    var sess = { token: tok, issuedAt: now, lastActiveAt: now };
    safeSet(sessionStorage, sessionKey(cafeId), sess);
    rec.activeSessionHash = sha256HexSync(tok);

    if (rememberDevice) {
      var devTok = randomHex(32);
      var exp = now + REMEMBER_TTL_MS;
      safeSet(localStorage, deviceTokenKey(cafeId), { token: devTok, expiresAt: exp });
      rec.rememberTokenHash = sha256HexSync(devTok);
      rec.rememberExpiresAt = exp;
    }
    writeRawAuth(cafeId, rec);
  }

  function isAuthenticated(cafeId) {
    if (isServerMode()) {
      return Boolean(getAdminToken(cafeId));
    }
    var rec = readRawAuth(cafeId);
    if (!rec || !rec.hash) return false;

    var autoMins = rec.autoLockMinutes !== undefined ? Number(rec.autoLockMinutes) : 60;
    var now = Date.now();

    var sess = safeGet(sessionStorage, sessionKey(cafeId), null);
    if (sess && sess.token && rec.activeSessionHash) {
      var tokHash = sha256HexSync(sess.token);
      if (timingSafeEqual(tokHash, rec.activeSessionHash)) {
        if (autoMins > 0 && sess.lastActiveAt && now - sess.lastActiveAt > autoMins * 60000) {
          safeRemove(sessionStorage, sessionKey(cafeId));
          rec.activeSessionHash = "";
          appendAuditEvent(rec, "session_expired", "قفل خودکار بر اثر عدم فعالیت");
          writeRawAuth(cafeId, rec);
          return false;
        }
        return true;
      }
    }

    // Check remembered device token (24h TTL, SHA-256 matched)
    var dev = safeGet(localStorage, deviceTokenKey(cafeId), null);
    if (dev && dev.token && rec.rememberTokenHash && Number(rec.rememberExpiresAt) > now) {
      var devHash = sha256HexSync(dev.token);
      if (timingSafeEqual(devHash, rec.rememberTokenHash)) {
        issueSession(cafeId, rec, false);
        return true;
      }
    }

    return false;
  }

  function touchSession(cafeId) {
    var sess = safeGet(sessionStorage, sessionKey(cafeId), null);
    if (sess && sess.token) {
      sess.lastActiveAt = Date.now();
      safeSet(sessionStorage, sessionKey(cafeId), sess);
    }
  }

  function logout(cafeId) {
    if (isServerMode()) {
      var tok = getAdminToken(cafeId);
      clearAdminToken(cafeId);
      apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/admin/logout",
        { method: "POST", headers: tok ? { "X-Admin-Token": tok } : {}, body: { lockAll: false } }
      ).catch(function () {});
    }
    safeRemove(sessionStorage, sessionKey(cafeId));
    safeRemove(sessionStorage, legacySessionKey(cafeId));
    safeRemove(localStorage, deviceTokenKey(cafeId));
    var rec = readRawAuth(cafeId);
    if (rec) {
      rec.activeSessionHash = "";
      rec.rememberTokenHash = "";
      rec.rememberExpiresAt = 0;
      appendAuditEvent(rec, "logout", "خروج دستی باریستا از پنل");
      writeRawAuth(cafeId, rec);
    }
  }

  function lockNow(cafeId) {
    if (isServerMode()) {
      var tok = getAdminToken(cafeId);
      clearAdminToken(cafeId);
      apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/admin/logout",
        { method: "POST", headers: tok ? { "X-Admin-Token": tok } : {}, body: { lockAll: true } }
      ).catch(function () {});
    }
    safeRemove(sessionStorage, sessionKey(cafeId));
    safeRemove(localStorage, deviceTokenKey(cafeId));
    var rec = readRawAuth(cafeId);
    if (rec) {
      rec.activeSessionHash = "";
      rec.rememberTokenHash = "";
      rec.rememberExpiresAt = 0;
      appendAuditEvent(rec, "locked", "قفل فوری پنل مدیریت");
      writeRawAuth(cafeId, rec);
    }
  }

  function applyFailedAttempt(cafeId, rec) {
    rec.failedAttempts = (Number(rec.failedAttempts) || 0) + 1;
    var lockSec = 0;
    if (rec.failedAttempts >= 10) lockSec = 300;
    else if (rec.failedAttempts >= 8) lockSec = 120;
    else if (rec.failedAttempts >= 5) lockSec = 30;
    if (lockSec > 0) {
      rec.lockUntil = Date.now() + lockSec * 1000;
      appendAuditEvent(rec, "lockout", "قفل موقت به مدت " + lockSec + " ثانیه پس از " + rec.failedAttempts + " تلاش ناموفق");
    } else {
      appendAuditEvent(rec, "login_failed", "تلاش ورود ناموفق (شماره " + rec.failedAttempts + ")");
    }
    writeRawAuth(cafeId, rec);
    return {
      ok: false,
      locked: lockSec > 0,
      remainingSec: lockSec,
      failedAttempts: rec.failedAttempts,
      attemptsBeforeLock: Math.max(0, 5 - rec.failedAttempts),
      error: lockSec > 0
        ? "به دلیل تلاش‌های ناموفق متعدد، ورود به مدت " + lockSec + " ثانیه مسدود شد."
        : "پین واردشده نادرست است.",
    };
  }

  function verifyPin(cafeId, pin, rememberDevice) {
    var clean = normalizeDigits(pin).trim();
    if (isServerMode()) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/admin/login", {
        method: "POST",
        body: { pin: clean, rememberDevice: Boolean(rememberDevice) },
      }).then(function (res) {
        if (res && res.ok && res.token) {
          setAdminToken(cafeId, res.token, res.expiresAt, Boolean(rememberDevice));
          authMetaCache[cafeId] = {
            fetchedAt: Date.now(),
            isDefault: Boolean(res.isDefault),
            lockStatus: { locked: false, remainingSec: 0, failedAttempts: 0 },
          };
          return { ok: true, locked: false, remainingSec: 0 };
        }
        if (res && res.locked) {
          authMetaCache[cafeId] = Object.assign({}, authMetaCache[cafeId] || {}, {
            fetchedAt: Date.now(),
            lockStatus: {
              locked: true,
              remainingSec: Number(res.remainingSec) || 0,
              failedAttempts: Number(res.failedAttempts) || 0,
            },
          });
        }
        return res || { ok: false, error: "خطا در برقراری ارتباط با سرور." };
      });
    }
    return ensureAuthInitialized(cafeId).then(function (rec) {
      var lock = getLockStatus(cafeId);
      if (lock.locked) {
        return {
          ok: false,
          locked: true,
          remainingSec: lock.remainingSec,
          failedAttempts: lock.failedAttempts,
          error: "ورود موقتاً مسدود است. لطفاً " + lock.remainingSec + " ثانیه صبر کنید.",
        };
      }
      if (!clean) {
        return { ok: false, locked: false, remainingSec: 0, error: "لطفاً پین ورود را وارد کنید." };
      }
      return derivePinHash(clean, rec.salt, rec.iter || PBKDF2_ITERATIONS).then(function (derived) {
        if (!timingSafeEqual(derived, rec.hash)) {
          return applyFailedAttempt(cafeId, rec);
        }
        rec.failedAttempts = 0;
        rec.lockUntil = 0;
        appendAuditEvent(rec, "login_success", rememberDevice ? "ورود موفق (با یادآوری ۲۴ ساعته)" : "ورود موفق");
        issueSession(cafeId, rec, Boolean(rememberDevice));
        return { ok: true, locked: false, remainingSec: 0 };
      });
    });
  }

  function verifyPinOnly(cafeId, pin) {
    var clean = normalizeDigits(pin).trim();
    if (isServerMode()) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/admin/verify-pin",
        { method: "POST", body: { pin: clean } },
        cafeId
      );
    }
    return ensureAuthInitialized(cafeId).then(function (rec) {
      var lock = getLockStatus(cafeId);
      if (lock.locked) {
        return { ok: false, locked: true, remainingSec: lock.remainingSec, error: "پنل موقتاً قفل است (" + lock.remainingSec + " ثانیه)." };
      }
      return derivePinHash(clean, rec.salt, rec.iter || PBKDF2_ITERATIONS).then(function (derived) {
        if (!timingSafeEqual(derived, rec.hash)) {
          return applyFailedAttempt(cafeId, rec);
        }
        return { ok: true };
      });
    });
  }

  var WEAK_PINS = {
    "1234": true, "4321": true, "0123": true, "3210": true,
    "12345": true, "54321": true, "123456": true, "654321": true,
    "1234567": true, "7654321": true, "12345678": true, "87654321": true,
    "1122": true, "2211": true, "1212": true, "2580": false
  };

  function validateNewPinPolicy(pinStr) {
    var clean = normalizeDigits(pinStr).trim();
    if (!/^\d{4,8}$/.test(clean)) {
      return { ok: false, error: "پین جدید باید فقط شامل ۴ تا ۸ رقم عددی باشد." };
    }
    if (/^(\d)\1+$/.test(clean)) {
      return { ok: false, error: "پین نمی‌تواند از ارقام تکراری (مثل 1111) تشکیل شود." };
    }
    if (WEAK_PINS[clean]) {
      return { ok: false, error: "این پین بیش از حد ساده است (مثل 1234 یا 123456). لطفاً پین امن‌تری انتخاب کنید." };
    }
    return { ok: true, clean: clean };
  }

  function changePin(cafeId, currentPin, newPin) {
    var cleanCur = normalizeDigits(currentPin).trim();
    var policy = validateNewPinPolicy(newPin);
    if (!policy.ok) {
      return Promise.resolve({ ok: false, error: policy.error });
    }
    if (cleanCur === policy.clean) {
      return Promise.resolve({ ok: false, error: "پین جدید نباید با پین فعلی یکسان باشد." });
    }

    if (isServerMode()) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/admin/change-pin",
        { method: "POST", body: { currentPin: cleanCur, newPin: policy.clean } },
        cafeId
      ).then(function (res) {
        if (res && res.ok && res.token) {
          setAdminToken(cafeId, res.token, res.expiresAt, false);
          if (authMetaCache[cafeId]) authMetaCache[cafeId].isDefault = false;
          fetchSecurityMeta(cafeId).catch(function () {});
        }
        return res;
      });
    }

    return ensureAuthInitialized(cafeId).then(function (rec) {
      var lock = getLockStatus(cafeId);
      if (lock.locked) {
        return { ok: false, locked: true, remainingSec: lock.remainingSec, error: "ورود موقتاً مسدود است (" + lock.remainingSec + " ثانیه)." };
      }
      return derivePinHash(cleanCur, rec.salt, rec.iter || PBKDF2_ITERATIONS).then(function (curHash) {
        if (!timingSafeEqual(curHash, rec.hash)) {
          var fail = applyFailedAttempt(cafeId, rec);
          return { ok: false, error: fail.locked ? fail.error : "پین فعلی نادرست است." };
        }
        var newSalt = randomHex(16);
        return derivePinHash(policy.clean, newSalt, PBKDF2_ITERATIONS).then(function (newHash) {
          rec.salt = newSalt;
          rec.hash = newHash;
          rec.iter = PBKDF2_ITERATIONS;
          rec.isDefault = false;
          rec.changedAt = new Date().toISOString();
          rec.failedAttempts = 0;
          rec.lockUntil = 0;
          rec.rememberTokenHash = "";
          rec.rememberExpiresAt = 0;
          safeRemove(localStorage, deviceTokenKey(cafeId));
          appendAuditEvent(rec, "pin_changed", "تغییر پین امنیتی و ابطال نشست‌های قبلی");
          issueSession(cafeId, rec, false);
          return { ok: true };
        });
      });
    });
  }

  function fetchSecurityMeta(cafeId) {
    if (!isServerMode()) return Promise.resolve(getSecurityMeta(cafeId));
    return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/admin/security-meta", {}, cafeId).then(function (res) {
      if (res && res.ok) {
        securityMetaCache[cafeId] = res;
        if (authMetaCache[cafeId]) authMetaCache[cafeId].isDefault = Boolean(res.isDefault);
      }
      return res;
    });
  }

  function getSecurityMeta(cafeId) {
    if (isServerMode() && securityMetaCache[cafeId]) {
      return securityMetaCache[cafeId];
    }
    var rec = readRawAuth(cafeId);
    if (!rec) {
      return {
        isDefault: isDefaultPin(cafeId),
        changedAt: null,
        autoLockMinutes: 60,
        failedAttempts: 0,
        lockStatus: getLockStatus(cafeId),
        auditLog: [],
      };
    }
    return {
      isDefault: Boolean(rec.isDefault),
      changedAt: rec.changedAt || null,
      autoLockMinutes: rec.autoLockMinutes !== undefined ? Number(rec.autoLockMinutes) : 60,
      failedAttempts: Number(rec.failedAttempts) || 0,
      lockStatus: getLockStatus(cafeId),
      auditLog: Array.isArray(rec.auditLog) ? rec.auditLog.slice() : [],
    };
  }

  function setAutoLockMinutes(cafeId, minutes) {
    var mins = parseInt(minutes, 10);
    if (!isFinite(mins) || mins < 0) mins = 60;
    if (isServerMode()) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/admin/autolock",
        { method: "PUT", body: { minutes: mins } },
        cafeId
      ).then(function () {
        return fetchSecurityMeta(cafeId).then(function () { return mins; });
      });
    }
    return ensureAuthInitialized(cafeId).then(function (rec) {
      rec.autoLockMinutes = mins;
      appendAuditEvent(rec, "autolock_updated", mins === 0 ? "قفل خودکار غیرفعال شد" : "تایمر قفل خودکار روی " + mins + " دقیقه تنظیم شد");
      writeRawAuth(cafeId, rec);
      return mins;
    });
  }

  /* ========= Backup & Helpers ========= */

  function exportJson(cafeId, includeLedger) {
    var out = {
      type: "cafe_imadmin_backup",
      version: 2,
      cafeId: cafeId,
      exportedAt: new Date().toISOString(),
      config: load(cafeId),
    };
    if (includeLedger && global.CafeKitchenBus && typeof global.CafeKitchenBus.getLedger === "function") {
      out.ledger = global.CafeKitchenBus.getLedger(cafeId);
    }
    return JSON.stringify(out, null, 2);
  }

  function importJson(cafeId, rawStr) {
    try {
      var parsed = JSON.parse(rawStr);
      var cfg = parsed && parsed.config ? parsed.config : parsed;
      if (!cfg || typeof cfg !== "object") return null;
      var saved = save(cafeId, cfg);
      if (saved && parsed && parsed.ledger && global.CafeKitchenBus && typeof global.CafeKitchenBus.importMergeLedgerJson === "function") {
        global.CafeKitchenBus.importMergeLedgerJson(cafeId, JSON.stringify({ ledger: parsed.ledger }));
      }
      return saved;
    } catch (e) {
      return null;
    }
  }

  function exportTemplateDataJs(mergedData) {
    return (
      "/**\n" +
      " * داده‌های منوی دیجیتال کافه (تولیدشده از پنل مدیریت)\n" +
      " */\n" +
      "window.CAFE_MENU_DATA = " +
      JSON.stringify(mergedData, null, 2) +
      ";\n"
    );
  }

  function parsePrice(input) {
    if (typeof input === "number") {
      return isFinite(input) && input > 0 ? Math.round(input) : 0;
    }
    var clean = normalizeDigits(input).replace(/[,،\s\u200c]+/g, "");
    if (!clean || clean.indexOf("رایگان") !== -1 || clean.toLowerCase().indexOf("free") !== -1) {
      return 0;
    }
    var m = clean.match(/\d+/);
    if (!m) return 0;
    var val = parseInt(m[0], 10);
    return isFinite(val) && val > 0 ? val : 0;
  }

  function formatPrice(num) {
    var n = Number(num || 0);
    if (!isFinite(n)) n = 0;
    return Math.round(n).toLocaleString("en-US");
  }

  function hashStr(str) {
    var s = String(str || "");
    var h = 5381;
    for (var i = 0; i < s.length; i++) {
      h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    }
    return h.toString(36);
  }

  function subscribe(cafeId, cb) {
    if (typeof cb !== "function") return function () {};
    var entry = { cafeId: String(cafeId || "*"), cb: cb };
    listeners.push(entry);
    return function unsubscribe() {
      var idx = listeners.indexOf(entry);
      if (idx !== -1) listeners.splice(idx, 1);
    };
  }

  global.addEventListener("storage", function (e) {
    if (!e || !e.key) {
      notifyLocal("*", { type: "storage" });
      return;
    }
    var m = e.key.match(/^cafe_admin_config_(.+)_v[12]$/);
    if (m) {
      notifyLocal(m[1], { type: "storage" });
    }
  });

  function connectEvents(cafeId, onEvent) {
    if (!isServerMode() || typeof global.EventSource !== "function") {
      return function () {};
    }
    var key = String(cafeId || "all");
    if (sseSources[key]) {
      try { sseSources[key].close(); } catch (e) {}
    }
    var es = new global.EventSource(getApiBase() + "/api/sites/" + encodeURIComponent(key) + "/events");
    sseSources[key] = es;
    es.onmessage = function (ev) {
      if (!ev || !ev.data) return;
      try {
        var parsed = JSON.parse(ev.data);
        if (typeof onEvent === "function") onEvent(parsed);
      } catch (e) {
        // ignore parse errors
      }
    };
    return function disconnect() {
      try { es.close(); } catch (e) {}
      if (sseSources[key] === es) delete sseSources[key];
    };
  }

  var hamiApi = {
    getPublic: getHamiPublic,
    getSettings: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/settings", {}, cafeId);
    },
    saveSettings: function (cafeId, settings) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/hami/settings",
        { method: "PUT", body: { settings: settings } },
        cafeId
      ).then(function (res) {
        if (res && res.hamiPublic) setHamiPublic(cafeId, res.hamiPublic);
        return res;
      });
    },
    testConnection: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/test", { method: "POST" }, cafeId);
    },
    pushCatalog: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/sync/push-catalog", { method: "POST" }, cafeId);
    },
    pullCatalog: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/sync/pull-catalog", { method: "POST" }, cafeId);
    },
    pullInvoices: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/sync/pull-invoices", { method: "POST" }, cafeId);
    },
    getMappings: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/mappings", {}, cafeId);
    },
    saveMappings: function (cafeId, mappings) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/hami/mappings",
        { method: "PUT", body: { mappings: mappings } },
        cafeId
      );
    },
    autoMatchMappings: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/mappings/auto-match", { method: "POST" }, cafeId);
    },
    getQueue: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/queue", {}, cafeId);
    },
    retryQueue: function (cafeId, jobId) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/hami/queue/retry",
        { method: "POST", body: jobId !== undefined && jobId !== null ? { jobId: jobId } : {} },
        cafeId
      );
    },
    deleteQueueJob: function (cafeId, jobId) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/hami/queue/" + encodeURIComponent(jobId),
        { method: "DELETE" },
        cafeId
      );
    },
    getLogs: function (cafeId) {
      return apiFetch("/api/sites/" + encodeURIComponent(cafeId) + "/hami/logs", {}, cafeId);
    },
    confirmInvoice: function (cafeId, orderId, note) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/orders/" + encodeURIComponent(orderId) + "/hami/confirm",
        { method: "POST", body: { note: note || "" } },
        cafeId
      );
    },
    rejectInvoice: function (cafeId, orderId, reasonCode, reasonText) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/orders/" + encodeURIComponent(orderId) + "/hami/reject",
        { method: "POST", body: { reasonCode: reasonCode || "other", reasonText: reasonText || "" } },
        cafeId
      );
    },
    resyncInvoice: function (cafeId, orderId) {
      return apiFetch(
        "/api/sites/" + encodeURIComponent(cafeId) + "/orders/" + encodeURIComponent(orderId) + "/hami/resync",
        { method: "POST" },
        cafeId
      );
    },
  };

  global.CafeAdminStore = {
    DEFAULT_PIN: DEFAULT_PIN,
    SHARED_IMAGES: SHARED_IMAGES,
    configKey: configKey,
    isServerMode: isServerMode,
    getApiBase: getApiBase,
    getAdminToken: getAdminToken,
    apiFetch: apiFetch,
    load: load,
    syncConfigFromServer: syncConfigFromServer,
    save: save,
    saveAsync: saveAsync,
    reset: reset,
    ensureAuthInitialized: ensureAuthInitialized,
    isDefaultPin: isDefaultPin,
    getLockStatus: getLockStatus,
    verifyPin: verifyPin,
    verifyPinOnly: verifyPinOnly,
    changePin: changePin,
    validateNewPinPolicy: validateNewPinPolicy,
    isAuthenticated: isAuthenticated,
    touchSession: touchSession,
    logout: logout,
    lockNow: lockNow,
    getSecurityMeta: getSecurityMeta,
    fetchSecurityMeta: fetchSecurityMeta,
    setAutoLockMinutes: setAutoLockMinutes,
    exportJson: exportJson,
    importJson: importJson,
    exportTemplateDataJs: exportTemplateDataJs,
    parsePrice: parsePrice,
    formatPrice: formatPrice,
    normalizeDigits: normalizeDigits,
    hashStr: hashStr,
    sha256HexSync: sha256HexSync,
    pbkdf2Sha256PureHex: pbkdf2Sha256PureHex,
    derivePinHash: derivePinHash,
    subscribe: subscribe,
    connectEvents: connectEvents,
    getHamiPublic: getHamiPublic,
    hami: hamiApi,
  };
})(window);

(function (global) {
  "use strict";

  var ORDERS_KEY = "cafe_kitchen_orders_v1";
  var SEQ_KEY = "cafe_kitchen_seq_v1";
  var CHANNEL_NAME = "cafe_order_channel_v2";
  var LEGACY_CHANNEL_NAME = "cafe_kitchen_channel";
  var LEDGER_PREFIX = "cafe_sales_ledger_";
  var LEDGER_SUFFIX = "_v2";
  var IDB_NAME = "CafeAdminForeverDB";
  var IDB_VERSION = 1;
  var IDB_STORE = "ledgers";

  var CAFE_META = {
    ansoo: { id: "ansoo", name: "کافه نمونه ۱", prefix: "C1", currency: "ریال" },
    august: { id: "august", name: "کافه نمونه ۲", prefix: "C2", currency: "تومان" },
    naya: { id: "naya", name: "کافه نمونه ۳", prefix: "C3", currency: "تومان" },
    florence: { id: "florence", name: "کافه نمونه ۴", prefix: "C4", currency: "تومان" },
    template: { id: "template", name: "کافه نمونه ۵", prefix: "C5", currency: "تومان" },
    brioche: { id: "brioche", name: "کافه نمونه ۶", prefix: "C6", currency: "تومان" },
  };

  var STATUS_LABELS = {
    new: { fa: "ارسال شده به سیستم کافی شاپ", en: "Sent to Coffee Shop System" },
    preparing: { fa: "در حال آماده‌سازی", en: "Preparing" },
    ready: { fa: "آماده تحویل", en: "Ready" },
    served: { fa: "تحویل داده شد", en: "Served" },
    cancelled: { fa: "لغو شده", en: "Cancelled" },
  };

  var HAMI_STATUS_LABELS = {
    not_synced: { fa: "ارسال نشده به حامی", en: "Not Synced" },
    queued: { fa: "در صف ارسال حامی", en: "Queued for Hami" },
    pending_confirmation: { fa: "در انتظار تایید حامی", en: "Awaiting Hami Confirmation" },
    confirmed: { fa: "تایید شده در حامی", en: "Confirmed in Hami" },
    rejected: { fa: "رد شده در حامی", en: "Rejected in Hami" },
    failed: { fa: "خطا در ارسال به حامی", en: "Hami Sync Error" },
  };

  var HAMI_REJECT_REASONS = [
    { code: "out_of_stock", fa: "اتمام موجودی اقلام / مواد اولیه", en: "Out of stock" },
    { code: "kitchen_busy", fa: "شلوغی آشپزخانه / عدم امکان آماده‌سازی", en: "Kitchen busy" },
    { code: "price_mismatch", fa: "مغایرت قیمت یا جزئیات فاکتور", en: "Price mismatch" },
    { code: "customer_cancelled", fa: "انصراف یا درخواست مشتری", en: "Customer cancelled" },
    { code: "branch_closed", fa: "خارج از ساعات سرویس‌دهی شعبه", en: "Branch closed" },
    { code: "other", fa: "سایر موارد", en: "Other" },
  ];

  function isServerMode() {
    if (global.CafeAdminStore && typeof global.CafeAdminStore.isServerMode === "function") {
      return global.CafeAdminStore.isServerMode();
    }
    if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.serverMode) return true;
    try {
      return Boolean(global.location && /^https?:$/i.test(global.location.protocol));
    } catch (e) {
      return false;
    }
  }

  function getApiBase() {
    if (global.CafeAdminStore && typeof global.CafeAdminStore.getApiBase === "function") {
      return global.CafeAdminStore.getApiBase();
    }
    if (global.__CAFE_SERVER_BOOT__ && typeof global.__CAFE_SERVER_BOOT__.apiBase === "string") {
      return global.__CAFE_SERVER_BOOT__.apiBase;
    }
    return "";
  }

  function getAdminTok(cafeId) {
    if (global.CafeAdminStore && typeof global.CafeAdminStore.getAdminToken === "function") {
      return global.CafeAdminStore.getAdminToken(cafeId);
    }
    try {
      var s = JSON.parse(sessionStorage.getItem("cafe_admin_srv_tok_" + cafeId + "_v2") || "null");
      if (s && s.token) return s.token;
    } catch (e) {}
    return "";
  }

  function srvFetch(path, opts, authCafeId) {
    if (global.CafeAdminStore && typeof global.CafeAdminStore.apiFetch === "function") {
      return global.CafeAdminStore.apiFetch(path, opts, authCafeId);
    }
    if (typeof global.fetch !== "function") return Promise.reject(new Error("fetch unavailable"));
    var options = Object.assign({ method: "GET" }, opts || {});
    var headers = Object.assign({ Accept: "application/json" }, options.headers || {});
    if (options.body !== undefined && typeof options.body !== "string") {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }
    if (authCafeId) {
      var tok = getAdminTok(authCafeId);
      if (tok) headers["X-Admin-Token"] = tok;
    }
    options.headers = headers;
    return global.fetch(getApiBase() + path, options).then(function (r) {
      return r.json().catch(function () { return { ok: r.ok }; });
    });
  }

  function getHamiPublicRules(cafeId) {
    if (global.CafeAdminStore && typeof global.CafeAdminStore.getHamiPublic === "function") {
      return global.CafeAdminStore.getHamiPublic(cafeId);
    }
    if (global.__CAFE_SERVER_BOOT__ && global.__CAFE_SERVER_BOOT__.cafeId === cafeId && global.__CAFE_SERVER_BOOT__.hamiPublic) {
      return global.__CAFE_SERVER_BOOT__.hamiPublic;
    }
    return safeGet("cafe_hami_pub_" + cafeId + "_v1", {
      enabled: false,
      taxRatePercent: 0,
      serviceChargePercent: 0,
      packagingFee: 0,
      deliveryFee: 0,
      requirePhoneForDelivery: true,
    });
  }

  function computeOrderFinancials(items, cafeId, orderType, discountAmount) {
    var rules = getHamiPublicRules(cafeId) || {};
    var oType = orderType || "dine_in";
    var subtotal = 0;
    var count = 0;
    (items || []).forEach(function (it) {
      if (!it) return;
      var q = Math.max(1, parseInt(it.qty, 10) || 1);
      var p = parsePrice(it.price);
      subtotal += p * q;
      count += q;
    });
    var disc = Math.max(0, Math.min(subtotal, parsePrice(discountAmount || 0)));
    var taxable = Math.max(0, subtotal - disc);
    var taxRate = Number(rules.taxRatePercent || 0);
    var srvRate = Number(rules.serviceChargePercent || 0);
    var taxAmount = taxRate > 0 ? Math.round(taxable * (taxRate / 100)) : 0;
    var serviceCharge = (oType === "dine_in" && srvRate > 0) ? Math.round(taxable * (srvRate / 100)) : 0;
    var packagingFee = (oType === "takeaway" || oType === "delivery") ? (parseInt(rules.packagingFee || 0, 10) || 0) : 0;
    var deliveryFee = oType === "delivery" ? (parseInt(rules.deliveryFee || 0, 10) || 0) : 0;
    var totalPrice = Math.max(0, taxable + taxAmount + serviceCharge + packagingFee + deliveryFee);
    return {
      totalCount: count,
      subtotalPrice: subtotal,
      discountAmount: disc,
      taxAmount: taxAmount,
      serviceCharge: serviceCharge,
      packagingFee: packagingFee,
      deliveryFee: deliveryFee,
      totalPrice: totalPrice,
    };
  }

  var listeners = [];
  var channel = null;
  var legacyChannel = null;

  function setupChannel(name) {
    try {
      if (typeof BroadcastChannel === "function") {
        var ch = new BroadcastChannel(name);
        ch.addEventListener("message", function (evt) {
          if (evt && evt.data && (evt.data.type === "orders-updated" || evt.data.type === "ledger-updated")) {
            notifyLocal(evt.data);
          }
        });
        return ch;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  channel = setupChannel(CHANNEL_NAME);
  legacyChannel = setupChannel(LEGACY_CHANNEL_NAME);

  function safeGet(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function safeSet(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (e) {
      return false;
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

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function getLocalDateKey(isoOrDate) {
    var d;
    if (isoOrDate instanceof Date) {
      d = isoOrDate;
    } else if (typeof isoOrDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) {
      return isoOrDate;
    } else if (isoOrDate) {
      d = new Date(isoOrDate);
    } else {
      d = new Date();
    }
    if (isNaN(d.getTime())) d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function parseLocalDateMidday(dateKey) {
    var m = String(dateKey || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return new Date();
    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10), 12, 0, 0);
  }

  function formatShamsiDate(dateKey) {
    var d = parseLocalDateMidday(dateKey);
    try {
      return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
      }).format(d);
    } catch (e) {
      try {
        return d.toLocaleDateString("fa-IR");
      } catch (e2) {
        return String(dateKey || "");
      }
    }
  }

  function formatShamsiShort(dateKey) {
    var d = parseLocalDateMidday(dateKey);
    try {
      return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(d);
    } catch (e) {
      return String(dateKey || "");
    }
  }

  function nextSequence() {
    var cur = parseInt(safeGet(SEQ_KEY, 100), 10);
    if (!isFinite(cur) || cur < 100) cur = 100;
    var nxt = cur + 1;
    safeSet(SEQ_KEY, nxt);
    return nxt;
  }

  function generateId() {
    return (
      "ord_" +
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).slice(2, 7)
    );
  }

  function resolveLiveCafeInfo(cafeId) {
    var fallback = CAFE_META[cafeId] || { id: cafeId, name: cafeId, prefix: "ORD", currency: "تومان" };
    try {
      if (global.CafeAdminStore && typeof global.CafeAdminStore.load === "function") {
        var cfg = global.CafeAdminStore.load(cafeId);
        if (cfg && cfg.info) {
          return {
            name: cfg.info.name ? String(cfg.info.name).trim() : fallback.name,
            currency: cfg.info.currency ? String(cfg.info.currency).trim() : fallback.currency,
          };
        }
      }
      var rawV2 = safeGet("cafe_admin_config_" + cafeId + "_v2", null) || safeGet("cafe_admin_config_" + cafeId + "_v1", null);
      if (rawV2 && rawV2.info) {
        return {
          name: rawV2.info.name ? String(rawV2.info.name).trim() : fallback.name,
          currency: rawV2.info.currency ? String(rawV2.info.currency).trim() : fallback.currency,
        };
      }
    } catch (e) {
      // ignore
    }
    return { name: fallback.name, currency: fallback.currency };
  }

  /* ========= IndexedDB Forever Mirror ========= */

  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      try {
        var req = global.indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = function (ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: "cafeId" });
          }
        };
        req.onsuccess = function (ev) {
          resolve(ev.target.result);
        };
        req.onerror = function () {
          reject(req.error || new Error("IDB open failed"));
        };
      } catch (e) {
        reject(e);
      }
    });
  }

  function idbGetLedger(cafeId) {
    return openIdb()
      .then(function (db) {
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction(IDB_STORE, "readonly");
            var st = tx.objectStore(IDB_STORE);
            var req = st.get(String(cafeId));
            req.onsuccess = function () {
              resolve(req.result || null);
            };
            req.onerror = function () {
              resolve(null);
            };
          } catch (e) {
            resolve(null);
          }
        });
      })
      .catch(function () {
        return null;
      });
  }

  function idbPutLedger(ledger) {
    return openIdb()
      .then(function (db) {
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction(IDB_STORE, "readwrite");
            var st = tx.objectStore(IDB_STORE);
            st.put(ledger);
            tx.oncomplete = function () {
              resolve(true);
            };
            tx.onerror = function () {
              resolve(false);
            };
          } catch (e) {
            resolve(false);
          }
        });
      })
      .catch(function () {
        return false;
      });
  }

  /* ========= Forever Daily Sales Ledger ========= */

  function ledgerKey(cafeId) {
    return LEDGER_PREFIX + String(cafeId || "default") + LEDGER_SUFFIX;
  }

  function emptyLedger(cafeId) {
    return {
      v: 2,
      cafeId: String(cafeId || "default"),
      days: {},
      updatedAt: null,
    };
  }

  function compactOrderForLedger(order) {
    return {
      id: String(order.id || generateId()),
      code: String(order.code || ""),
      createdAt: String(order.createdAt || new Date().toISOString()),
      updatedAt: String(order.updatedAt || order.createdAt || new Date().toISOString()),
      tableNumber: String(order.tableNumber || ""),
      customerName: String(order.customerName || ""),
      customerPhone: String(order.customerPhone || ""),
      orderType: String(order.orderType || "dine_in"),
      paymentMethod: String(order.paymentMethod || "unpaid"),
      notes: String(order.notes || ""),
      items: Array.isArray(order.items)
        ? order.items.map(function (it) {
            return {
              id: String(it.id || ""),
              name: String(it.name || ""),
              variant: String(it.variant || ""),
              price: parsePrice(it.price),
              qty: Math.max(1, parseInt(it.qty, 10) || 1),
              subtotal: parsePrice(it.price) * Math.max(1, parseInt(it.qty, 10) || 1),
            };
          })
        : [],
      totalCount: Number(order.totalCount) || 0,
      totalPrice: Number(order.totalPrice) || 0,
      currency: String(order.currency || "تومان"),
      status: STATUS_LABELS[order.status] ? order.status : "new",
      source: order.source === "barista" ? "barista" : "menu",
      hamiInvoiceNumber: String(order.hamiInvoiceNumber || ""),
      hamiStatus: String(order.hamiStatus || "not_synced"),
    };
  }

  function normalizeLedger(cafeId, raw) {
    var base = emptyLedger(cafeId);
    if (!raw || typeof raw !== "object") return base;
    if (raw.days && typeof raw.days === "object") {
      Object.keys(raw.days).forEach(function (dk) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dk)) return;
        var entry = raw.days[dk];
        if (!entry || typeof entry !== "object") return;
        var list = Array.isArray(entry.orders) ? entry.orders : [];
        base.days[dk] = {
          date: dk,
          orders: list.filter(Boolean).map(compactOrderForLedger),
        };
      });
    }
    base.updatedAt = raw.updatedAt || null;
    return base;
  }

  function mergeLedgers(cafeId, a, b) {
    var la = normalizeLedger(cafeId, a);
    var lb = normalizeLedger(cafeId, b);
    var out = emptyLedger(cafeId);
    var allDates = {};
    Object.keys(la.days).forEach(function (d) { allDates[d] = true; });
    Object.keys(lb.days).forEach(function (d) { allDates[d] = true; });

    Object.keys(allDates).forEach(function (dk) {
      var byId = {};
      var orderList = [];
      function absorb(ord) {
        if (!ord || !ord.id) return;
        var existing = byId[ord.id];
        if (!existing) {
          byId[ord.id] = compactOrderForLedger(ord);
          orderList.push(byId[ord.id]);
        } else {
          var tNew = Date.parse(ord.updatedAt || ord.createdAt || "") || 0;
          var tOld = Date.parse(existing.updatedAt || existing.createdAt || "") || 0;
          if (tNew >= tOld) {
            var idx = orderList.indexOf(existing);
            var fresh = compactOrderForLedger(ord);
            byId[ord.id] = fresh;
            if (idx !== -1) orderList[idx] = fresh;
          }
        }
      }
      if (la.days[dk] && Array.isArray(la.days[dk].orders)) la.days[dk].orders.forEach(absorb);
      if (lb.days[dk] && Array.isArray(lb.days[dk].orders)) lb.days[dk].orders.forEach(absorb);
      orderList.sort(function (x, y) {
        return (Date.parse(y.createdAt) || 0) - (Date.parse(x.createdAt) || 0);
      });
      if (orderList.length) {
        out.days[dk] = { date: dk, orders: orderList };
      }
    });
    out.updatedAt = new Date().toISOString();
    return out;
  }

  function saveLedgerSync(cafeId, ledger) {
    var normalized = normalizeLedger(cafeId, ledger);
    normalized.updatedAt = new Date().toISOString();
    // Always mirror full forever archive to IndexedDB first
    idbPutLedger(normalized);

    // Save to localStorage; if quota exceeded, keep recent 180 days in LS while full archive stays in IndexedDB
    if (!safeSet(ledgerKey(cafeId), normalized)) {
      var sortedKeys = Object.keys(normalized.days).sort().reverse();
      var trimmed = emptyLedger(cafeId);
      trimmed.updatedAt = normalized.updatedAt;
      var limit = Math.min(sortedKeys.length, 180);
      for (var i = 0; i < limit; i++) {
        trimmed.days[sortedKeys[i]] = normalized.days[sortedKeys[i]];
      }
      if (!safeSet(ledgerKey(cafeId), trimmed)) {
        var minimal = emptyLedger(cafeId);
        minimal.updatedAt = normalized.updatedAt;
        for (var j = 0; j < Math.min(sortedKeys.length, 30); j++) {
          minimal.days[sortedKeys[j]] = normalized.days[sortedKeys[j]];
        }
        safeSet(ledgerKey(cafeId), minimal);
      }
    }
    return normalized;
  }

  function getLedger(cafeId) {
    return normalizeLedger(cafeId, safeGet(ledgerKey(cafeId), null));
  }

  function getLedgerAsync(cafeId) {
    var local = getLedger(cafeId);
    return idbGetLedger(cafeId).then(function (remote) {
      if (!remote) {
        if (Object.keys(local.days).length > 0) idbPutLedger(local);
        return local;
      }
      var merged = mergeLedgers(cafeId, local, remote);
      saveLedgerSync(cafeId, merged);
      return merged;
    });
  }

  function recordOrderInLedger(order) {
    if (!order || !order.cafeId || !order.id) return;
    var cafeId = String(order.cafeId);
    var dk = getLocalDateKey(order.createdAt);
    var ledger = getLedger(cafeId);
    if (!ledger.days[dk]) {
      ledger.days[dk] = { date: dk, orders: [] };
    }
    var compact = compactOrderForLedger(order);
    var existingIdx = -1;
    for (var i = 0; i < ledger.days[dk].orders.length; i++) {
      if (ledger.days[dk].orders[i].id === compact.id) {
        existingIdx = i;
        break;
      }
    }
    if (existingIdx !== -1) {
      ledger.days[dk].orders[existingIdx] = compact;
    } else {
      ledger.days[dk].orders.unshift(compact);
    }
    saveLedgerSync(cafeId, ledger);

    // Also merge with any older IDB data asynchronously so historical days are never overwritten
    idbGetLedger(cafeId).then(function (remote) {
      if (!remote) return;
      var merged = mergeLedgers(cafeId, remote, ledger);
      idbPutLedger(merged);
    });
  }

  function updateOrderStatusInLedger(cafeId, orderId, status) {
    if (!orderId || !STATUS_LABELS[status]) return;
    var targetCafes = cafeId ? [String(cafeId)] : Object.keys(CAFE_META);
    var now = new Date().toISOString();

    targetCafes.forEach(function (cid) {
      var ledger = getLedger(cid);
      var changed = false;
      Object.keys(ledger.days).forEach(function (dk) {
        var list = ledger.days[dk].orders || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].id === orderId) {
            list[i].status = status;
            list[i].updatedAt = now;
            changed = true;
          }
        }
      });
      if (changed) {
        saveLedgerSync(cid, ledger);
      }
      idbGetLedger(cid).then(function (remote) {
        if (!remote || !remote.days) return;
        var rChanged = false;
        Object.keys(remote.days).forEach(function (dk) {
          var list = (remote.days[dk] && remote.days[dk].orders) || [];
          for (var i = 0; i < list.length; i++) {
            if (list[i].id === orderId) {
              list[i].status = status;
              list[i].updatedAt = now;
              rChanged = true;
            }
          }
        });
        if (rChanged) {
          remote.updatedAt = now;
          idbPutLedger(remote);
        }
      });
    });
  }

  function backfillLedgersFromActiveQueue() {
    var orders = safeGet(ORDERS_KEY, []);
    if (!Array.isArray(orders) || !orders.length) return;
    var grouped = {};
    orders.forEach(function (o) {
      if (!o || !o.cafeId || !o.id) return;
      if (!grouped[o.cafeId]) grouped[o.cafeId] = [];
      grouped[o.cafeId].push(o);
    });
    Object.keys(grouped).forEach(function (cid) {
      var ledger = getLedger(cid);
      var changed = false;
      grouped[cid].forEach(function (ord) {
        var dk = getLocalDateKey(ord.createdAt);
        if (!ledger.days[dk]) ledger.days[dk] = { date: dk, orders: [] };
        var exists = ledger.days[dk].orders.some(function (x) { return x.id === ord.id; });
        if (!exists) {
          ledger.days[dk].orders.push(compactOrderForLedger(ord));
          changed = true;
        }
      });
      if (changed) saveLedgerSync(cid, ledger);
    });
  }

  function computeDayStatsFromOrders(dateLabel, orders) {
    var list = Array.isArray(orders) ? orders : [];
    var totalRevenue = 0;
    var orderCount = 0;
    var cancelledCount = 0;
    var itemCount = 0;
    var itemsMap = {};
    var hourly = {};

    list.forEach(function (ord) {
      if (!ord) return;
      if (ord.status === "cancelled") {
        cancelledCount++;
        return;
      }
      orderCount++;
      totalRevenue += Number(ord.totalPrice) || 0;
      itemCount += Number(ord.totalCount) || 0;

      try {
        var hr = new Date(ord.createdAt).getHours();
        if (isFinite(hr)) hourly[hr] = (hourly[hr] || 0) + (Number(ord.totalPrice) || 0);
      } catch (e) {
        // ignore
      }

      (ord.items || []).forEach(function (it) {
        var key = String(it.name || "").trim() + "||" + String(it.variant || "").trim();
        if (!itemsMap[key]) {
          itemsMap[key] = {
            key: key,
            name: String(it.name || ""),
            variant: String(it.variant || ""),
            qty: 0,
            revenue: 0,
            unitPrice: parsePrice(it.price),
          };
        }
        var qty = Math.max(1, parseInt(it.qty, 10) || 1);
        var sub = Number(it.subtotal) || parsePrice(it.price) * qty;
        itemsMap[key].qty += qty;
        itemsMap[key].revenue += sub;
      });
    });

    var itemsBreakdown = Object.keys(itemsMap)
      .map(function (k) { return itemsMap[k]; })
      .sort(function (a, b) {
        if (b.qty !== a.qty) return b.qty - a.qty;
        return b.revenue - a.revenue;
      });

    return {
      date: dateLabel,
      totalRevenue: totalRevenue,
      orderCount: orderCount,
      cancelledCount: cancelledCount,
      itemCount: itemCount,
      avgOrder: orderCount > 0 ? Math.round(totalRevenue / orderCount) : 0,
      itemsBreakdown: itemsBreakdown,
      hourlyBuckets: hourly,
      orders: list.slice().sort(function (a, b) {
        return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
      }),
    };
  }

  function computeDayStats(dayEntry) {
    if (!dayEntry) return computeDayStatsFromOrders("", []);
    return computeDayStatsFromOrders(dayEntry.date || "", dayEntry.orders || []);
  }

  function computeRangeStats(ledger, dateKeys) {
    var l = ledger || { days: {} };
    var combined = [];
    (dateKeys || []).forEach(function (dk) {
      if (l.days[dk] && Array.isArray(l.days[dk].orders)) {
        combined = combined.concat(l.days[dk].orders);
      }
    });
    return computeDayStatsFromOrders("range", combined);
  }

  function computeAllTimeStats(ledger) {
    var l = ledger || { days: {} };
    var keys = Object.keys(l.days || {}).sort().reverse();
    var allOrders = [];
    var daySummaries = [];
    keys.forEach(function (dk) {
      var st = computeDayStats(l.days[dk]);
      daySummaries.push({
        date: dk,
        totalRevenue: st.totalRevenue,
        orderCount: st.orderCount,
        cancelledCount: st.cancelledCount,
        itemCount: st.itemCount,
      });
      allOrders = allOrders.concat(l.days[dk].orders || []);
    });
    var agg = computeDayStatsFromOrders("all", allOrders);
    return {
      totalRevenue: agg.totalRevenue,
      totalOrders: agg.orderCount,
      cancelledOrders: agg.cancelledCount,
      totalItems: agg.itemCount,
      avgOrder: agg.avgOrder,
      daysCount: keys.length,
      sortedDays: keys,
      daySummaries: daySummaries,
      itemsBreakdown: agg.itemsBreakdown,
    };
  }

  function exportLedgerJson(cafeId) {
    return JSON.stringify(
      {
        type: "cafe_forever_sales_ledger",
        version: 2,
        cafeId: cafeId,
        exportedAt: new Date().toISOString(),
        ledger: getLedger(cafeId),
      },
      null,
      2
    );
  }

  function importMergeLedgerJson(cafeId, rawStr) {
    try {
      var parsed = JSON.parse(rawStr);
      var incoming = parsed && parsed.ledger ? parsed.ledger : parsed;
      if (!incoming || !incoming.days || typeof incoming.days !== "object") return null;
      var current = getLedger(cafeId);
      var merged = mergeLedgers(cafeId, current, incoming);
      saveLedgerSync(cafeId, merged);
      broadcastUpdate({ type: "ledger-updated" });
      return merged;
    } catch (e) {
      return null;
    }
  }

  function csvEscape(val) {
    var s = String(val === undefined || val === null ? "" : val);
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function exportLedgerCsv(cafeId, dateKeyOrAll, ledgerOverride) {
    var ledger = ledgerOverride || getLedger(cafeId);
    var keys = Object.keys(ledger.days || {}).sort().reverse();
    if (dateKeyOrAll && dateKeyOrAll !== "all") {
      keys = keys.filter(function (k) { return k === dateKeyOrAll; });
    }
    var rows = [
      ["تاریخ شمسی", "تاریخ میلادی", "کد سفارش", "ساعت", "میز", "مشتری", "منبع", "وضعیت", "اقلام", "مبلغ کل", "واحد پول"]
        .map(csvEscape)
        .join(","),
    ];
    keys.forEach(function (dk) {
      var shamsi = formatShamsiShort(dk);
      var orders = (ledger.days[dk] && ledger.days[dk].orders) || [];
      orders.forEach(function (ord) {
        var timeStr = "";
        try {
          timeStr = new Date(ord.createdAt).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
        } catch (e) {
          timeStr = "";
        }
        var itemsStr = (ord.items || [])
          .map(function (it) {
            return it.qty + "× " + it.name + (it.variant ? " (" + it.variant + ")" : "");
          })
          .join(" | ");
        rows.push(
          [
            shamsi,
            dk,
            ord.code || "",
            timeStr,
            ord.tableNumber || "",
            ord.customerName || "",
            ord.source === "barista" ? "ثبت دستی باریستا" : "سفارش آنلاین منو",
            getStatusLabel(ord.status, "fa"),
            itemsStr,
            ord.totalPrice || 0,
            ord.currency || "تومان",
          ]
            .map(csvEscape)
            .join(",")
        );
      });
    });
    return "\uFEFF" + rows.join("\r\n");
  }

  /* ========= Active Queue Functions ========= */

  function getOrders(cafeId) {
    var list = safeGet(ORDERS_KEY, []);
    if (!Array.isArray(list)) list = [];
    if (cafeId && cafeId !== "all") {
      return list.filter(function (o) {
        return o && o.cafeId === cafeId;
      });
    }
    return list;
  }

  function broadcastUpdate(meta) {
    var payload = {
      type: (meta && meta.type) || "orders-updated",
      ts: Date.now(),
      orderId: meta && meta.orderId ? meta.orderId : null,
      status: meta && meta.status ? meta.status : null,
    };
    if (channel) {
      try {
        channel.postMessage(payload);
      } catch (e) {
        // ignore channel errors on restricted origins
      }
    }
    if (legacyChannel) {
      try {
        legacyChannel.postMessage(payload);
      } catch (e) {
        // ignore
      }
    }
    notifyLocal(payload);
  }

  function notifyLocal(payload) {
    var snapshot = listeners.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](getOrders(), payload);
      } catch (e) {
        // isolate subscriber failures
      }
    }
  }

  function upsertLocalOrder(serverOrder) {
    if (!serverOrder || !serverOrder.id) return;
    var orders = getOrders();
    var idx = -1;
    for (var i = 0; i < orders.length; i++) {
      if (orders[i] && orders[i].id === serverOrder.id) {
        idx = i;
        break;
      }
    }
    if (idx !== -1) {
      orders[idx] = Object.assign({}, orders[idx], serverOrder);
    } else {
      orders.unshift(serverOrder);
    }
    safeSet(ORDERS_KEY, orders);
    recordOrderInLedger(serverOrder);
    broadcastUpdate({ orderId: serverOrder.id, status: serverOrder.status });
  }

  function replaceCafeOrdersLocally(cafeId, serverList) {
    if (!Array.isArray(serverList)) return;
    var existing = getOrders();
    var out;
    if (!cafeId || cafeId === "all") {
      out = serverList.slice();
    } else {
      var others = existing.filter(function (o) { return o && o.cafeId !== cafeId; });
      out = serverList.concat(others);
      out.sort(function (a, b) {
        return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
      });
    }
    safeSet(ORDERS_KEY, out);
    serverList.forEach(function (ord) { recordOrderInLedger(ord); });
    notifyLocal({ type: "orders-updated", source: "server" });
  }

  function addOrder(payload) {
    var data = payload || {};
    var cafeId = String(data.cafeId || "template");
    var meta = CAFE_META[cafeId] || { id: cafeId, name: data.cafeName || cafeId, prefix: "ORD", currency: "تومان" };
    var liveInfo = resolveLiveCafeInfo(cafeId);
    var rawItems = Array.isArray(data.items) ? data.items : [];
    if (!rawItems.length) return null;

    var items = [];
    for (var i = 0; i < rawItems.length; i++) {
      var it = rawItems[i];
      if (!it) continue;
      var qty = Math.max(1, parseInt(it.qty, 10) || 1);
      var price = parsePrice(it.price);
      var subtotal = price * qty;
      items.push({
        id: String(it.id || "item_" + i),
        name: String(it.name || "").trim(),
        variant: String(it.variant || "").trim(),
        price: price,
        qty: qty,
        subtotal: subtotal,
      });
    }

    if (!items.length) return null;

    var orderType = data.orderType === "takeaway" || data.orderType === "delivery" ? data.orderType : "dine_in";
    var discountAmount = data.source === "barista" ? parsePrice(data.discountAmount || 0) : 0;
    var fin = computeOrderFinancials(items, cafeId, orderType, discountAmount);

    var seq = nextSequence();
    var now = new Date().toISOString();
    var code = data.code ? String(data.code).trim() : meta.prefix + "-" + seq;
    var tableNumber = normalizeDigits(data.tableNumber || "").trim();
    if (!tableNumber) {
      tableNumber = orderType === "takeaway" ? "بیرون‌بر" : (orderType === "delivery" ? "پیک" : "");
    }

    var order = {
      id: data.id ? String(data.id) : generateId(),
      code: code,
      cafeId: cafeId,
      cafeName: String(data.cafeName || liveInfo.name || meta.name).trim(),
      currency: String(data.currency || liveInfo.currency || meta.currency).trim(),
      orderType: orderType,
      tableNumber: tableNumber,
      customerName: String(data.customerName || "").trim(),
      customerPhone: normalizeDigits(data.customerPhone || "").trim(),
      deliveryAddress: String(data.deliveryAddress || "").trim(),
      notes: String(data.notes || "").trim(),
      paymentMethod: data.source === "barista" ? String(data.paymentMethod || "unpaid") : "unpaid",
      paymentRefId: data.source === "barista" ? String(data.paymentRefId || "").trim() : "",
      items: items,
      totalCount: fin.totalCount,
      subtotalPrice: fin.subtotalPrice,
      discountAmount: fin.discountAmount,
      taxAmount: fin.taxAmount,
      serviceCharge: fin.serviceCharge,
      packagingFee: fin.packagingFee,
      deliveryFee: fin.deliveryFee,
      totalPrice: fin.totalPrice,
      status: STATUS_LABELS[data.status] ? data.status : "new",
      source: data.source === "barista" ? "barista" : "menu",
      hamiInvoiceId: "",
      hamiInvoiceNumber: "",
      hamiStatus: isServerMode() ? "queued" : "not_synced",
      hamiRejectReason: "",
      hamiConfirmedAt: "",
      hamiRejectedAt: "",
      hamiLastError: "",
      createdAt: now,
      updatedAt: now,
    };

    var orders = getOrders();
    orders.unshift(order);
    safeSet(ORDERS_KEY, orders);
    recordOrderInLedger(order);
    broadcastUpdate({ orderId: order.id, status: order.status });

    if (isServerMode()) {
      var endpoint = order.source === "barista"
        ? "/api/sites/" + encodeURIComponent(cafeId) + "/orders/barista"
        : "/api/sites/" + encodeURIComponent(cafeId) + "/orders";
      var reqOpts = { method: "POST", body: order, keepalive: true };
      var srvP = srvFetch(endpoint, reqOpts, order.source === "barista" ? cafeId : null)
        .then(function (res) {
          if (res && res.ok && res.order) {
            upsertLocalOrder(res.order);
            return res.order;
          }
          return order;
        })
        .catch(function () {
          return order;
        });
      try {
        Object.defineProperty(order, "_serverPromise", { value: srvP, enumerable: false, configurable: true });
      } catch (e) {
        order._serverPromise = srvP;
      }
    }
    return order;
  }

  function updateStatus(orderId, status, opts) {
    if (!STATUS_LABELS[status]) return null;
    var orders = getOrders();
    var updated = null;
    var now = new Date().toISOString();

    for (var i = 0; i < orders.length; i++) {
      if (orders[i] && orders[i].id === orderId) {
        orders[i].status = status;
        orders[i].updatedAt = now;
        updated = orders[i];
        break;
      }
    }

    if (updated) {
      safeSet(ORDERS_KEY, orders);
    }
    updateOrderStatusInLedger(updated ? updated.cafeId : null, orderId, status);
    broadcastUpdate({ orderId: orderId, status: status });

    var cid = (opts && opts.cafeId) || (updated && updated.cafeId);
    if (isServerMode() && cid) {
      var path = (opts && opts.viaKds)
        ? "/api/kds/orders/" + encodeURIComponent(cid) + "/" + encodeURIComponent(orderId) + "/status"
        : "/api/sites/" + encodeURIComponent(cid) + "/orders/" + encodeURIComponent(orderId) + "/status";
      var method = (opts && opts.viaKds) ? "POST" : "PATCH";
      srvFetch(path, { method: method, body: { status: status } }, (opts && opts.viaKds) ? null : cid)
        .then(function (res) {
          if (res && res.ok && res.order) {
            upsertLocalOrder(res.order);
          }
        })
        .catch(function () {});
    }
    return updated;
  }

  function removeOrder(orderId, opts) {
    // Only removes from active queue; permanent daily sales ledger is NEVER deleted
    var orders = getOrders();
    var removedObj = null;
    var filtered = orders.filter(function (o) {
      if (o && o.id === orderId) {
        removedObj = o;
        return false;
      }
      return Boolean(o);
    });
    if (filtered.length === orders.length) return false;
    safeSet(ORDERS_KEY, filtered);
    broadcastUpdate({ orderId: orderId });

    var cid = (opts && opts.cafeId) || (removedObj && removedObj.cafeId);
    if (isServerMode() && cid) {
      var path = (opts && opts.viaKds)
        ? "/api/kds/orders/" + encodeURIComponent(cid) + "/" + encodeURIComponent(orderId)
        : "/api/sites/" + encodeURIComponent(cid) + "/orders/" + encodeURIComponent(orderId);
      srvFetch(path, { method: "DELETE" }, (opts && opts.viaKds) ? null : cid).catch(function () {});
    }
    return true;
  }

  function clearOrders(cafeId) {
    // Only clears active queue; permanent daily sales ledger is NEVER deleted
    if (cafeId && cafeId !== "all") {
      var remaining = getOrders().filter(function (o) {
        return o && o.cafeId !== cafeId;
      });
      safeSet(ORDERS_KEY, remaining);
      if (isServerMode()) {
        srvFetch("/api/sites/" + encodeURIComponent(cafeId) + "/orders", { method: "DELETE" }, cafeId).catch(function () {});
      }
    } else {
      safeSet(ORDERS_KEY, []);
    }
    broadcastUpdate({});
  }

  function syncOrdersFromServer(cafeId, mode) {
    if (!isServerMode()) return Promise.resolve({ ok: true, orders: getOrders(cafeId) });
    if (mode === "kds") {
      return srvFetch("/api/kds/orders?cafe=" + encodeURIComponent(cafeId || "all")).then(function (res) {
        if (res && res.ok && Array.isArray(res.orders)) {
          replaceCafeOrdersLocally(cafeId || "all", res.orders);
        }
        return res;
      });
    }
    if (mode === "admin") {
      return srvFetch("/api/sites/" + encodeURIComponent(cafeId) + "/orders", {}, cafeId).then(function (res) {
        if (res && res.ok && Array.isArray(res.orders)) {
          replaceCafeOrdersLocally(cafeId, res.orders);
        }
        return res;
      });
    }
    // Customer tracking mode: only track orders stored in this customer's browser
    var local = getOrders(cafeId);
    if (!local.length) return Promise.resolve({ ok: true, orders: [] });
    var ids = local.map(function (o) { return o.id; }).slice(0, 50).join(",");
    return srvFetch("/api/sites/" + encodeURIComponent(cafeId) + "/orders/track?ids=" + encodeURIComponent(ids))
      .then(function (res) {
        if (res && res.ok && Array.isArray(res.orders)) {
          res.orders.forEach(function (so) { upsertLocalOrder(so); });
        }
        return res;
      });
  }

  function syncLedgerFromServer(cafeId) {
    if (!isServerMode()) return Promise.resolve(getLedger(cafeId));
    return srvFetch("/api/sites/" + encodeURIComponent(cafeId) + "/ledger", {}, cafeId).then(function (res) {
      if (res && res.ok && res.ledger) {
        return saveLedgerSync(cafeId, res.ledger);
      }
      return getLedger(cafeId);
    });
  }

  function confirmHamiInvoice(cafeId, orderId, note, viaKds) {
    if (!isServerMode()) return Promise.resolve({ ok: false, error: "برای تایید فاکتور در حامی، صفحه باید از طریق سرور باز شود." });
    var path = viaKds
      ? "/api/kds/orders/" + encodeURIComponent(cafeId) + "/" + encodeURIComponent(orderId) + "/hami/confirm"
      : "/api/sites/" + encodeURIComponent(cafeId) + "/orders/" + encodeURIComponent(orderId) + "/hami/confirm";
    return srvFetch(path, { method: "POST", body: { note: note || "" } }, viaKds ? null : cafeId).then(function (res) {
      if (res && res.order) upsertLocalOrder(res.order);
      return res;
    });
  }

  function rejectHamiInvoice(cafeId, orderId, reasonCode, reasonText, viaKds) {
    if (!isServerMode()) return Promise.resolve({ ok: false, error: "برای رد فاکتور در حامی، صفحه باید از طریق سرور باز شود." });
    var path = viaKds
      ? "/api/kds/orders/" + encodeURIComponent(cafeId) + "/" + encodeURIComponent(orderId) + "/hami/reject"
      : "/api/sites/" + encodeURIComponent(cafeId) + "/orders/" + encodeURIComponent(orderId) + "/hami/reject";
    return srvFetch(
      path,
      { method: "POST", body: { reasonCode: reasonCode || "other", reasonText: reasonText || "" } },
      viaKds ? null : cafeId
    ).then(function (res) {
      if (res && res.order) upsertLocalOrder(res.order);
      return res;
    });
  }

  function resyncHamiInvoice(cafeId, orderId) {
    if (!isServerMode()) return Promise.resolve({ ok: false, error: "حالت آفلاین" });
    return srvFetch(
      "/api/sites/" + encodeURIComponent(cafeId) + "/orders/" + encodeURIComponent(orderId) + "/hami/resync",
      { method: "POST" },
      cafeId
    ).then(function (res) {
      if (res && res.order) upsertLocalOrder(res.order);
      return res;
    });
  }

  function getHamiStatusLabel(hamiStatus, lang) {
    var entry = HAMI_STATUS_LABELS[hamiStatus] || HAMI_STATUS_LABELS.not_synced;
    return lang === "en" ? entry.en : entry.fa;
  }

  function getStatusLabel(status, lang) {
    var entry = STATUS_LABELS[status] || STATUS_LABELS.new;
    return lang === "en" ? entry.en : entry.fa;
  }

  function getStatusMeta(status, lang) {
    return {
      key: STATUS_LABELS[status] ? status : "new",
      label: getStatusLabel(status, lang),
    };
  }

  function subscribe(callback) {
    if (typeof callback !== "function") {
      return function () {};
    }
    listeners.push(callback);
    return function unsubscribe() {
      var idx = listeners.indexOf(callback);
      if (idx !== -1) listeners.splice(idx, 1);
    };
  }

  global.addEventListener("storage", function (e) {
    if (!e || e.key === ORDERS_KEY || e.key === null || (e.key && e.key.indexOf(LEDGER_PREFIX) === 0)) {
      notifyLocal({ type: "storage" });
    }
  });

  backfillLedgersFromActiveQueue();

  var api = {
    ORDERS_KEY: ORDERS_KEY,
    CAFE_META: CAFE_META,
    STATUS_LABELS: STATUS_LABELS,
    HAMI_STATUS_LABELS: HAMI_STATUS_LABELS,
    HAMI_REJECT_REASONS: HAMI_REJECT_REASONS,
    isServerMode: isServerMode,
    getHamiPublicRules: getHamiPublicRules,
    computeOrderFinancials: computeOrderFinancials,
    getOrders: getOrders,
    addOrder: addOrder,
    updateStatus: updateStatus,
    removeOrder: removeOrder,
    clearOrders: clearOrders,
    syncOrdersFromServer: syncOrdersFromServer,
    syncLedgerFromServer: syncLedgerFromServer,
    confirmHamiInvoice: confirmHamiInvoice,
    rejectHamiInvoice: rejectHamiInvoice,
    resyncHamiInvoice: resyncHamiInvoice,
    upsertLocalOrder: upsertLocalOrder,
    getStatusLabel: getStatusLabel,
    getStatusMeta: getStatusMeta,
    getHamiStatusLabel: getHamiStatusLabel,
    formatPrice: formatPrice,
    parsePrice: parsePrice,
    normalizeDigits: normalizeDigits,
    subscribe: subscribe,
    // Forever Daily Sales Ledger API
    getLocalDateKey: getLocalDateKey,
    formatShamsiDate: formatShamsiDate,
    formatShamsiShort: formatShamsiShort,
    getLedger: getLedger,
    getLedgerAsync: getLedgerAsync,
    computeDayStats: computeDayStats,
    computeRangeStats: computeRangeStats,
    computeAllTimeStats: computeAllTimeStats,
    exportLedgerJson: exportLedgerJson,
    importMergeLedgerJson: importMergeLedgerJson,
    exportLedgerCsv: exportLedgerCsv,
    saveLedgerSync: saveLedgerSync,
  };

  global.CafeKitchenBus = api;
  global.CafeOrderBus = api;
})(window);

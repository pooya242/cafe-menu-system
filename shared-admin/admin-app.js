(function (global) {
  "use strict";

  var store = global.CafeAdminStore;
  var bus = global.CafeOrderBus || global.CafeKitchenBus;
  var profile = global.ADMIN_SITE_PROFILE;
  if (!store || !profile) return;

  var cafeId = profile.cafeId;
  var cfg = store.load(cafeId);
  var activeTab = "dashboard";
  var productFilters = { search: "", category: "all", status: "all" };
  var orderStatusFilter = "active";
  var salesSelection = { mode: "day", dateKey: bus ? bus.getLocalDateKey(new Date()) : "" };
  var cachedLedger = bus ? bus.getLedger(cafeId) : { days: {} };
  var soundEnabled = true;
  var seenOrderIds = {};
  var orderWatchInitialized = false;
  var audioCtx = null;
  var toastTimer = null;
  var lockTickTimer = null;
  var sessionCheckTimer = null;
  var lastTouchAt = 0;
  var eventDisconnect = null;
  var hamiState = {
    subTab: "config",
    loading: false,
    loaded: false,
    settings: null,
    stats: {
      queuePending: 0,
      queueFailed: 0,
      ordersPendingHami: 0,
      ordersConfirmedHami: 0,
      ordersRejectedHami: 0,
      ordersFailedHami: 0,
    },
    mappings: [],
    mappingSearch: "",
    queue: [],
    logs: [],
    error: "",
  };

  function getSimulatorUrl() {
    var apiBase = store && typeof store.getApiBase === "function" ? store.getApiBase() : "";
    return (apiBase || "") + "/hami-simulator.html?cafe=" + encodeURIComponent(cafeId);
  }

  function refreshHamiData(alsoRender) {
    if (!store || !store.isServerMode || !store.isServerMode() || !store.isAuthenticated(cafeId) || !store.hami) {
      return Promise.resolve();
    }
    hamiState.loading = true;
    hamiState.error = "";
    return Promise.all([
      store.hami.getSettings(cafeId),
      store.hami.getMappings(cafeId),
      store.hami.getQueue(cafeId),
      store.hami.getLogs(cafeId),
    ])
      .then(function (arr) {
        var sRes = arr[0] || {};
        var mRes = arr[1] || {};
        var qRes = arr[2] || {};
        var lRes = arr[3] || {};
        if (sRes.settings) hamiState.settings = sRes.settings;
        if (sRes.stats) hamiState.stats = sRes.stats;
        if (Array.isArray(mRes.mappings)) hamiState.mappings = mRes.mappings;
        if (Array.isArray(qRes.queue)) hamiState.queue = qRes.queue;
        if (Array.isArray(lRes.logs)) hamiState.logs = lRes.logs;
        hamiState.loaded = true;
        hamiState.loading = false;
        if (alsoRender) {
          if (activeTab === "hami" && !isModalOpen()) renderMain();
          else updateSidebarAndTopbarCounts(getMergedState());
        }
      })
      .catch(function (err) {
        hamiState.loading = false;
        hamiState.error = (err && err.message) || "خطا در دریافت اطلاعات اتصال حامی";
        if (alsoRender && activeTab === "hami" && !isModalOpen()) renderMain();
      });
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (node) node.innerHTML = "";
  }

  function isModalOpen() {
    var b = document.getElementById("admModalBackdrop");
    return Boolean(b && b.classList.contains("is-open"));
  }

  function getCurrency(merged) {
    if (merged && merged.info && merged.info.currency) return String(merged.info.currency).trim();
    if (cfg && cfg.info && cfg.info.currency) return String(cfg.info.currency).trim();
    return profile.currency || "تومان";
  }

  function getPriceStep() {
    if (profile.priceStep && isFinite(profile.priceStep)) return Number(profile.priceStep);
    return profile.currency === "ریال" ? 50000 : 5000;
  }

  function toPreviewImgSrc(src) {
    var s = String(src || "").trim();
    if (!s) return "../../shared-images/espresso.jpg";
    if (s.indexOf("data:") === 0 || s.indexOf("http") === 0) return s;
    if (s.indexOf("../shared-images/") === 0) return "../../" + s.slice(3);
    if (s.indexOf("shared-images/") === 0) return "../../" + s;
    if (s.indexOf("assets/") === 0) return "../" + s;
    return s;
  }

  function showToast(msg) {
    var t = document.getElementById("admToast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.remove("is-visible");
    }, 2600);
  }

  function playChime() {
    if (!soundEnabled) return;
    try {
      var Ctx = global.AudioContext || global.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(function () {});
      }
      var now = audioCtx.currentTime;
      [880, 1174.66].forEach(function (freq, idx) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.25);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.26);
      });
    } catch (e) {
      // ignore autoplay block
    }
  }

  function normFa(str) {
    return store
      .normalizeDigits(str)
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/ة/g, "ه")
      .replace(/[أإآ]/g, "ا")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function formatFaTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      return "";
    }
  }

  function formatFaDateTime(iso) {
    try {
      return new Date(iso).toLocaleString("fa-IR", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (e) {
      return String(iso || "");
    }
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    var a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  /* ========= Base Catalog Extraction ========= */

  function getBaseCatalog() {
    if (cafeId === "ansoo" && global.ANSOO_ADMIN_CATALOG) {
      return {
        info: Object.assign({}, global.ANSOO_ADMIN_CATALOG.info || {}),
        categories: (global.ANSOO_ADMIN_CATALOG.categories || []).slice(),
        items: (global.ANSOO_ADMIN_CATALOG.items || []).slice(),
      };
    }
    if (cafeId === "florence" && global.FLORENCE_ADMIN_CATALOG) {
      return {
        info: Object.assign({}, global.FLORENCE_ADMIN_CATALOG.info || {}),
        categories: (global.FLORENCE_ADMIN_CATALOG.categories || []).slice(),
        items: (global.FLORENCE_ADMIN_CATALOG.items || []).slice(),
      };
    }
    if (cafeId === "brioche" && global.BRIOCHE_ADMIN_CATALOG) {
      return {
        info: Object.assign({}, global.BRIOCHE_ADMIN_CATALOG.info || {}),
        categories: (global.BRIOCHE_ADMIN_CATALOG.categories || []).slice(),
        items: (global.BRIOCHE_ADMIN_CATALOG.items || []).slice(),
      };
    }
    if (cafeId === "august" && global.AUGUST_MENU_DATA) {
      var augCats = [];
      var augItems = [];
      (global.AUGUST_MENU_DATA.categories || []).forEach(function (c) {
        augCats.push({ id: String(c.id), name: c.name, image: c.image || "" });
        (c.items || []).forEach(function (it) {
          augItems.push({
            id: String(it.id),
            categoryId: String(c.id),
            name: it.name,
            description: it.description || "",
            price: store.parsePrice(it.price),
            image: it.image || "",
            available: it.available !== false,
          });
        });
      });
      return {
        info: {
          name: "کافه نمونه 2",
          slogan: "کیفیت اتفاقی نیست",
          tagline: "",
          hours: "هر روز هفته از ساعت شش صبح تا دوازده شب",
          address: "آدرس شما",
          phone: "تلفن شما",
        },
        categories: augCats,
        items: augItems,
      };
    }
    if (cafeId === "naya" && global.NAYA_MENU_DATA) {
      var nCats = [];
      var nItems = [];
      (global.NAYA_MENU_DATA.categories || []).forEach(function (c) {
        nCats.push({ id: String(c.id), name: c.name, image: c.image || "" });
        (c.items || []).forEach(function (it) {
          nItems.push({
            id: String(it.id),
            categoryId: String(c.id),
            name: it.name,
            description: it.description || "",
            price: store.parsePrice(it.price),
            image: it.image || "",
            available: it.available !== false,
          });
        });
      });
      return {
        info: {
          name: "کافه نمونه 3",
          slogan: "نمونه 3 ، رفیق بی ریا",
          tagline: "سرو انواع صبحانه و بار سرد و گرم و بازی‌های فکری",
          hours: "هرروز هفته از 6 الی 2 بامداد",
          address: "آدرس شما",
          phone: "تلفن شما",
        },
        categories: nCats,
        items: nItems,
      };
    }
    if (cafeId === "template" && global.CAFE_MENU_DATA) {
      var d = global.CAFE_MENU_DATA;
      var tCats = (d.categories || [])
        .filter(function (c) { return c.id !== "all"; })
        .map(function (c) { return { id: String(c.id), name: c.title, subtitle: c.subtitle || "", icon: c.icon || "" }; });
      var tItems = (d.products || []).map(function (p) {
        var vars = Array.isArray(p.variants) && p.variants.length
          ? p.variants.map(function (v) { return { label: v.label, price: store.parsePrice(v.price), icon: v.icon || "☕" }; })
          : [];
        return {
          id: "tpl_" + p.id,
          rawId: p.id,
          categoryId: String(p.category),
          name: p.title,
          enName: p.enTitle || "",
          description: p.description || "",
          price: vars.length ? vars[0].price : store.parsePrice(p.price),
          variants: vars,
          image: p.image || "",
          available: p.available !== false,
        };
      });
      return { info: Object.assign({}, d.cafe || {}), categories: tCats, items: tItems };
    }
    return { info: { name: profile.siteTitle }, categories: [], items: [] };
  }

  function getMergedState() {
    var base = getBaseCatalog();
    cfg = store.load(cafeId);

    var info = Object.assign({ currency: profile.currency, bannerText: "", showBanner: true }, base.info, cfg.info || {});
    var catsMap = {};
    var categories = [];

    base.categories.forEach(function (c) {
      var ov = (cfg.categoryOverrides && cfg.categoryOverrides[c.id]) || {};
      var mergedCat = {
        id: String(c.id),
        name: ov.name !== undefined ? ov.name : c.name,
        enName: ov.enName !== undefined ? ov.enName : (c.enName || ""),
        subtitle: ov.subtitle !== undefined ? ov.subtitle : (c.subtitle || ""),
        icon: ov.icon !== undefined ? ov.icon : (c.icon || ""),
        image: ov.image !== undefined ? ov.image : (c.image || ""),
        hidden: Boolean(ov.hidden),
        isCustom: false,
      };
      catsMap[mergedCat.id] = mergedCat;
      categories.push(mergedCat);
    });

    (cfg.customCategories || []).forEach(function (cc) {
      if (!cc || !cc.id) return;
      var ov = (cfg.categoryOverrides && cfg.categoryOverrides[cc.id]) || {};
      var mergedCustomCat = {
        id: String(cc.id),
        name: ov.name !== undefined ? ov.name : cc.name,
        enName: ov.enName !== undefined ? ov.enName : (cc.enName || ""),
        subtitle: ov.subtitle !== undefined ? ov.subtitle : (cc.subtitle || ""),
        icon: ov.icon !== undefined ? ov.icon : (cc.icon || "✨"),
        image: ov.image !== undefined ? ov.image : (cc.image || "../shared-images/latte.jpg"),
        hidden: Boolean(ov.hidden),
        isCustom: true,
      };
      catsMap[mergedCustomCat.id] = mergedCustomCat;
      categories.push(mergedCustomCat);
    });

    var items = [];
    base.items.forEach(function (it) {
      var ov = (cfg.itemOverrides && cfg.itemOverrides[it.id]) || {};
      var vars = Array.isArray(ov.variants) ? ov.variants : (Array.isArray(it.variants) ? it.variants : []);
      items.push({
        id: String(it.id),
        categoryId: String(ov.categoryId || it.categoryId),
        origCategoryId: String(it.categoryId),
        name: ov.name !== undefined ? ov.name : it.name,
        enName: ov.enName !== undefined ? ov.enName : (it.enName || ""),
        description: ov.description !== undefined ? ov.description : (it.description || ""),
        enDescription: ov.enDescription !== undefined ? ov.enDescription : (it.enDescription || ""),
        price: ov.price !== undefined ? store.parsePrice(ov.price) : store.parsePrice(it.price),
        variants: vars.map(function (v) {
          return {
            label: v.label,
            price: store.parsePrice(v.price) || store.parsePrice(v.label),
            icon: v.icon || "☕",
            hamiCode: v.hamiCode || "",
          };
        }),
        hamiCode: ov.hamiCode !== undefined ? ov.hamiCode : (it.hamiCode || ""),
        image: ov.image !== undefined ? ov.image : (it.image || ""),
        available: ov.available !== undefined ? Boolean(ov.available) : (it.available !== false),
        hidden: Boolean(ov.hidden),
        isCustom: false,
        isModified: Object.keys(ov).length > 0,
      });
    });

    (cfg.customItems || []).forEach(function (ci) {
      if (!ci || !ci.id) return;
      var vars = Array.isArray(ci.variants) ? ci.variants : [];
      items.push({
        id: String(ci.id),
        categoryId: String(ci.categoryId || (categories[0] ? categories[0].id : "general")),
        name: ci.name || "",
        enName: ci.enName || "",
        description: ci.description || "",
        enDescription: ci.enDescription || "",
        price: vars.length ? (store.parsePrice(vars[0].price) || store.parsePrice(vars[0].label)) : store.parsePrice(ci.price),
        variants: vars.map(function (v) {
          return {
            label: v.label,
            price: store.parsePrice(v.price) || store.parsePrice(v.label),
            icon: v.icon || "☕",
            hamiCode: v.hamiCode || "",
          };
        }),
        hamiCode: ci.hamiCode || "",
        image: ci.image || "../shared-images/espresso.jpg",
        available: ci.available !== false,
        hidden: Boolean(ci.hidden),
        isCustom: true,
        isModified: true,
      });
    });

    return { info: info, categories: categories, catsMap: catsMap, items: items };
  }

  function mutateAndSave(mutator, toastMsg) {
    var draft = store.load(cafeId);
    mutator(draft);
    var saved = store.save(cafeId, draft);
    if (!saved) {
      showToast("خطا: حافظه مرورگر پر است. از تصاویر کم‌حجم‌تر استفاده کنید.");
      return false;
    }
    cfg = saved;
    if (toastMsg) showToast(toastMsg);
    renderMain();
    return true;
  }

  function getTabsList() {
    var tabs = [
      { id: "dashboard", label: "داشبورد زنده", icon: "📊" },
      { id: "orders", label: "سیستم کافی شاپ", icon: "🧾" },
      { id: "sales", label: "فروش روزانه و آرشیو", icon: "💰" },
      { id: "products", label: "محصولات و قیمت‌ها", icon: "☕" },
      { id: "categories", label: "دسته‌بندی‌ها", icon: "🗂️" },
      { id: "info", label: "اطلاعات و بنر سایت", icon: "🏪" },
      { id: "appearance", label: "ظاهر، تم و مهر", icon: "🎨" },
    ];
    if (profile.capabilities && profile.capabilities.surveysKey) {
      tabs.push({ id: "surveys", label: "نظرسنجی مشتریان", icon: "⭐" });
    }
    if (profile.capabilities && profile.capabilities.accountKey) {
      tabs.push({ id: "accounts", label: "حساب‌های کاربری", icon: "👤" });
    }
    tabs.push({ id: "hami", label: "اتصال حامی (API)", icon: "🔌" });
    tabs.push({ id: "settings", label: "امنیت، پین و پشتیبان", icon: "🔐" });
    return tabs;
  }

  function closeMobileDrawer() {
    var sb = document.getElementById("admSidebar");
    var ov = document.getElementById("admDrawerOverlay");
    if (sb) sb.classList.remove("is-open");
    if (ov) ov.classList.remove("is-open");
  }

  function openModal(title, buildBodyFn, buildFootFn) {
    var backdrop = document.getElementById("admModalBackdrop");
    var mTitle = document.getElementById("admModalTitle");
    var mBody = document.getElementById("admModalBody");
    var mFoot = document.getElementById("admModalFoot");
    mTitle.textContent = title;
    clear(mBody);
    clear(mFoot);
    buildBodyFn(mBody);
    if (buildFootFn) {
      buildFootFn(mFoot, closeModal);
    }
    backdrop.classList.add("is-open");
  }

  function closeModal() {
    var backdrop = document.getElementById("admModalBackdrop");
    if (backdrop) backdrop.classList.remove("is-open");
  }

  /* ========= Reusable Image Picker Helper ========= */

  function buildImagePickerSection(stateObj, labelText) {
    var imgSec = el("div", "adm-field");
    imgSec.appendChild(el("label", "adm-label", labelText || "تصویر"));
    var imgTop = el("div", "adm-topbar-actions");
    imgTop.style.marginBottom = "8px";

    var preview = el("img", "adm-prod-thumb");
    preview.src = toPreviewImgSrc(stateObj.image);
    var inImg = el("input", "adm-input");
    inImg.style.flex = "1 1 180px";
    inImg.dir = "ltr";
    inImg.value = stateObj.image || "";
    inImg.oninput = function () {
      stateObj.image = inImg.value;
      preview.src = toPreviewImgSrc(stateObj.image);
    };

    var fileInp = el("input");
    fileInp.type = "file";
    fileInp.accept = "image/*";
    fileInp.style.display = "none";
    var uploadBtn = el("button", "adm-btn adm-btn-sm adm-btn-primary", "آپلود عکس");
    uploadBtn.type = "button";
    uploadBtn.onclick = function () { fileInp.click(); };
    fileInp.onchange = function () {
      var f = fileInp.files && fileInp.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function (ev) {
        var imgObj = new Image();
        imgObj.onload = function () {
          var maxW = 420;
          var scale = imgObj.width > maxW ? maxW / imgObj.width : 1;
          var canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(imgObj.width * scale));
          canvas.height = Math.max(1, Math.round(imgObj.height * scale));
          var ctx = canvas.getContext("2d");
          ctx.drawImage(imgObj, 0, 0, canvas.width, canvas.height);
          var dataUrl = canvas.toDataURL("image/jpeg", 0.78);
          stateObj.image = dataUrl;
          inImg.value = dataUrl;
          preview.src = dataUrl;
          showToast("تصویر آماده ذخیره شد");
        };
        imgObj.src = ev.target.result;
      };
      reader.readAsDataURL(f);
    };

    imgTop.appendChild(preview);
    imgTop.appendChild(inImg);
    imgTop.appendChild(uploadBtn);
    imgTop.appendChild(fileInp);
    imgSec.appendChild(imgTop);

    var searchGallery = el("input", "adm-input");
    searchGallery.type = "search";
    searchGallery.dir = "ltr";
    searchGallery.placeholder = "Filter gallery (latte, cake, burger, pizza...)";
    searchGallery.style.marginBottom = "8px";
    searchGallery.style.padding = "7px 10px";
    searchGallery.style.fontSize = "0.8rem";
    imgSec.appendChild(searchGallery);

    var imgGrid = el("div", "adm-img-grid");
    function drawGallery() {
      clear(imgGrid);
      var q = searchGallery.value.trim().toLowerCase();
      store.SHARED_IMAGES.filter(function (fn) {
        return !q || fn.toLowerCase().indexOf(q) !== -1;
      }).forEach(function (fn) {
        var rel = "../shared-images/" + fn;
        var opt = el("button", "adm-img-option" + (stateObj.image === rel ? " is-selected" : ""));
        opt.type = "button";
        opt.title = fn;
        var im = el("img");
        im.src = "../../shared-images/" + fn;
        im.loading = "lazy";
        opt.appendChild(im);
        opt.onclick = function () {
          stateObj.image = rel;
          inImg.value = rel;
          preview.src = toPreviewImgSrc(rel);
          imgGrid.querySelectorAll(".adm-img-option").forEach(function (x) { x.classList.remove("is-selected"); });
          opt.classList.add("is-selected");
        };
        imgGrid.appendChild(opt);
      });
    }
    searchGallery.oninput = drawGallery;
    drawGallery();
    imgSec.appendChild(imgGrid);
    return imgSec;
  }

  /* ========= Order Ticket Card ========= */

  function printSingleTicket(card) {
    var hostPanel = card.closest(".adm-panel");
    if (hostPanel) hostPanel.classList.add("adm-print-host");
    document.body.classList.add("adm-printing-single");
    card.classList.add("is-printing");
    var cleanup = function () {
      document.body.classList.remove("adm-printing-single");
      card.classList.remove("is-printing");
      if (hostPanel) hostPanel.classList.remove("adm-print-host");
      global.removeEventListener("afterprint", cleanup);
    };
    global.addEventListener("afterprint", cleanup);
    try {
      global.print();
    } finally {
      setTimeout(cleanup, 600);
    }
  }

  function openHamiRejectModal(ord) {
    if (!bus || !ord) return;
    var reasons = Array.isArray(bus.HAMI_REJECT_REASONS) && bus.HAMI_REJECT_REASONS.length
      ? bus.HAMI_REJECT_REASONS
      : [
          { code: "out_of_stock", fa: "اتمام موجودی اقلام / مواد اولیه" },
          { code: "kitchen_busy", fa: "شلوغی آشپزخانه یا عدم امکان آماده‌سازی" },
          { code: "price_mismatch", fa: "مغایرت قیمت یا جزئیات فاکتور" },
          { code: "customer_cancelled", fa: "انصراف یا درخواست مشتری" },
          { code: "branch_closed", fa: "خارج از ساعات سرویس‌دهی شعبه" },
          { code: "other", fa: "سایر موارد" },
        ];

    openModal(
      "رد فاکتور فروش در حامی (#" + ord.code + ")",
      function (body) {
        var warn = el(
          "div",
          "adm-info-banner adm-info-banner--warn",
          "با رد کردن این فاکتور، وضعیت فاکتور در حامی (Reject Invoice) ثبت شده و سفارش هم‌زمان به «لغوشده» تغییر می‌کند."
        );
        body.appendChild(warn);

        var fReason = el("div", "adm-field");
        fReason.appendChild(el("label", "adm-label", "علت رد فاکتور در حامی *"));
        var selReason = el("select", "adm-select");
        reasons.forEach(function (r) {
          var op = el("option", null, r.fa);
          op.value = r.code;
          selReason.appendChild(op);
        });
        fReason.appendChild(selReason);
        body.appendChild(fReason);

        var fNote = el("div", "adm-field");
        fNote.appendChild(el("label", "adm-label", "توضیحات تکمیلی (نمایش به مشتری و حامی)"));
        var inNote = el("textarea", "adm-textarea");
        inNote.rows = 2;
        inNote.placeholder = "مثال: متأسفانه شیر بادام تمام شده است...";
        fNote.appendChild(inNote);
        body.appendChild(fNote);

        var errBox = el("div", "adm-error-box");
        body.appendChild(errBox);

        body._submitReject = function () {
          errBox.style.display = "none";
          return bus
            .rejectHamiInvoice(cafeId, ord.id, selReason.value, inNote.value.trim())
            .then(function (res) {
              if (!res || res.ok === false) {
                errBox.textContent = (res && res.error) || "خطا در ارسال درخواست رد فاکتور به حامی";
                errBox.style.display = "block";
                return false;
              }
              showToast("❌ فاکتور سفارش #" + ord.code + " در حامی رد شد");
              refreshHamiData(false);
              renderMain();
              return true;
            })
            .catch(function (err) {
              errBox.textContent = (err && err.message) || "خطای ارتباط با سرور";
              errBox.style.display = "block";
              return false;
            });
        };
      },
      function (foot, close) {
        var cBtn = el("button", "adm-btn", "انصراف");
        cBtn.type = "button";
        cBtn.onclick = close;
        var okBtn = el("button", "adm-btn adm-btn-danger", "✕ ثبت رد فاکتور در حامی");
        okBtn.type = "button";
        okBtn.onclick = function () {
          okBtn.disabled = true;
          document
            .getElementById("admModalBody")
            ._submitReject()
            .then(function (done) {
              okBtn.disabled = false;
              if (done) close();
            });
        };
        foot.appendChild(cBtn);
        foot.appendChild(okBtn);
      }
    );
  }

  function hamiPillClass(hStatus) {
    if (hStatus === "confirmed") return "adm-hami-pill adm-hami-pill--confirmed";
    if (hStatus === "rejected") return "adm-hami-pill adm-hami-pill--rejected";
    if (hStatus === "failed") return "adm-hami-pill adm-hami-pill--failed";
    if (hStatus === "queued") return "adm-hami-pill adm-hami-pill--pending";
    if (hStatus === "pending_confirmation") return "adm-hami-pill adm-hami-pill--pending_confirm";
    return "adm-hami-pill";
  }

  function orderTypeLabelFa(t) {
    if (t === "takeaway") return "🛍️ بیرون‌بر";
    if (t === "delivery") return "🛵 ارسال با پیک";
    return "🍽️ سالن";
  }

  function paymentLabelFa(pm) {
    if (pm === "cash") return "نقدی";
    if (pm === "pos") return "کارتخوان";
    if (pm === "online") return "آنلاین";
    return "";
  }

  function buildOrderCard(ord, merged) {
    var sKey = ord.status || "new";
    var curLabel = ord.currency || getCurrency(merged);
    var card = el("div", "adm-order-card adm-order-card--" + sKey);

    var head = el("div", "adm-order-head");
    var leftWrap = el("div");
    var bdi = el("bdi", null, "#" + ord.code);
    bdi.dir = "ltr";
    bdi.style.fontWeight = "900";
    bdi.style.fontSize = "0.96rem";
    leftWrap.appendChild(bdi);
    if (ord.source === "barista") {
      leftWrap.appendChild(document.createTextNode(" "));
      leftWrap.appendChild(el("span", "adm-badge adm-badge--warn", "حضوری"));
    }

    var rightWrap = el("div");
    rightWrap.style.display = "flex";
    rightWrap.style.flexWrap = "wrap";
    rightWrap.style.alignItems = "center";
    rightWrap.style.gap = "6px";
    if (ord.orderType) {
      rightWrap.appendChild(el("span", "adm-order-type-pill", orderTypeLabelFa(ord.orderType)));
    }
    if (ord.tableNumber) {
      var tbl = /^(?:میز|table|بیرون|پیک)(?:\s|:|$)/i.test(ord.tableNumber) ? ord.tableNumber : "میز " + ord.tableNumber;
      rightWrap.appendChild(el("span", "adm-table-pill", tbl));
    }
    rightWrap.appendChild(el("span", "adm-badge adm-badge--" + sKey, bus ? bus.getStatusLabel(sKey, "fa") : sKey));

    head.appendChild(leftWrap);
    head.appendChild(rightWrap);
    card.appendChild(head);

    var metaParts = [];
    if (ord.createdAt) metaParts.push("ساعت: " + formatFaTime(ord.createdAt));
    if (ord.customerName) metaParts.push("مشتری: " + ord.customerName);
    if (ord.customerPhone) metaParts.push("تلفن: " + ord.customerPhone);
    var pLbl = paymentLabelFa(ord.paymentMethod);
    if (pLbl) metaParts.push("پرداخت: " + pLbl);
    if (metaParts.length) {
      card.appendChild(el("div", "adm-prod-meta", metaParts.join("  •  ")));
    }
    if (ord.deliveryAddress) {
      card.appendChild(el("div", "adm-prod-meta", "📍 آدرس ارسال: " + ord.deliveryAddress));
    }

    var itemsBox = el("div", "adm-order-items");
    (ord.items || []).forEach(function (it) {
      var line = el("div", "adm-order-item-line");
      line.appendChild(el("span", null, it.qty + " × " + it.name + (it.variant ? " (" + it.variant + ")" : "")));
      line.appendChild(el("span", "adm-prod-meta", store.formatPrice(it.subtotal) + " " + curLabel));
      itemsBox.appendChild(line);
    });
    card.appendChild(itemsBox);

    var srvChg = ord.serviceCharge || ord.serviceChargeAmount || 0;
    var hasFees = (ord.taxAmount || 0) > 0 || srvChg > 0 || (ord.packagingFee || 0) > 0 || (ord.deliveryFee || 0) > 0 || (ord.discountAmount || 0) > 0;
    if (hasFees) {
      var feeBox = el("div", "adm-order-fees");
      var subLine = el("div", "adm-order-fee-line");
      subLine.appendChild(el("span", null, "جمع اقلام"));
      subLine.appendChild(el("span", null, store.formatPrice(ord.subtotalPrice || 0) + " " + curLabel));
      feeBox.appendChild(subLine);
      if ((ord.taxAmount || 0) > 0) {
        var txL = el("div", "adm-order-fee-line");
        txL.appendChild(el("span", null, "مالیات ارزش افزوده"));
        txL.appendChild(el("span", null, "+" + store.formatPrice(ord.taxAmount) + " " + curLabel));
        feeBox.appendChild(txL);
      }
      if (srvChg > 0) {
        var svL = el("div", "adm-order-fee-line");
        svL.appendChild(el("span", null, "حق سرویس"));
        svL.appendChild(el("span", null, "+" + store.formatPrice(srvChg) + " " + curLabel));
        feeBox.appendChild(svL);
      }
      if ((ord.packagingFee || 0) > 0) {
        var pkL = el("div", "adm-order-fee-line");
        pkL.appendChild(el("span", null, "بسته‌بندی"));
        pkL.appendChild(el("span", null, "+" + store.formatPrice(ord.packagingFee) + " " + curLabel));
        feeBox.appendChild(pkL);
      }
      if ((ord.deliveryFee || 0) > 0) {
        var dlL = el("div", "adm-order-fee-line");
        dlL.appendChild(el("span", null, "هزینه ارسال پیک"));
        dlL.appendChild(el("span", null, "+" + store.formatPrice(ord.deliveryFee) + " " + curLabel));
        feeBox.appendChild(dlL);
      }
      if ((ord.discountAmount || 0) > 0) {
        var dsL = el("div", "adm-order-fee-line");
        dsL.appendChild(el("span", null, "تخفیف"));
        dsL.appendChild(el("span", null, "-" + store.formatPrice(ord.discountAmount) + " " + curLabel));
        feeBox.appendChild(dsL);
      }
      card.appendChild(feeBox);
    }

    if (ord.notes) {
      card.appendChild(el("div", "adm-order-notes", "یادداشت سیستم کافی شاپ: " + ord.notes));
    }

    var hStatus = ord.hamiStatus || "not_synced";
    var serverMode = store.isServerMode && store.isServerMode();
    if (serverMode || hStatus !== "not_synced") {
      var hBar = el("div", "adm-hami-bar");
      var hMeta = el("div", "adm-hami-meta");
      var hLabel = bus && bus.getHamiStatusLabel ? bus.getHamiStatusLabel(hStatus, "fa") : hStatus;
      hMeta.appendChild(el("span", hamiPillClass(hStatus), "🧾 حامی: " + hLabel));
      if (ord.hamiInvoiceNumber) {
        var invWrap = el("span");
        invWrap.style.fontWeight = "700";
        invWrap.style.color = "#cbd5e1";
        invWrap.appendChild(document.createTextNode("شماره فاکتور: "));
        var invBdi = el("bdi", null, ord.hamiInvoiceNumber);
        invBdi.dir = "ltr";
        invWrap.appendChild(invBdi);
        hMeta.appendChild(invWrap);
      }
      if (hStatus === "rejected" && ord.hamiRejectReason) {
        hMeta.appendChild(el("span", "adm-prod-meta", "علت رد: " + ord.hamiRejectReason));
      }
      if (ord.hamiLastError) {
        hMeta.appendChild(el("span", "adm-prod-meta", "خطا: " + ord.hamiLastError));
      }
      hBar.appendChild(hMeta);

      if (serverMode && bus) {
        var hActs = el("div", "adm-topbar-actions");
        if (hStatus !== "confirmed" && hStatus !== "rejected") {
          var btnConfirm = el("button", "adm-btn adm-btn-sm adm-btn-success", "✓ تایید فاکتور حامی");
          btnConfirm.type = "button";
          btnConfirm.onclick = function () {
            btnConfirm.disabled = true;
            bus
              .confirmHamiInvoice(cafeId, ord.id, "")
              .then(function (res) {
                btnConfirm.disabled = false;
                if (res && res.ok !== false) {
                  showToast("✓ فاکتور سفارش #" + ord.code + " در حامی تایید شد");
                  refreshHamiData(false);
                  renderMain();
                } else {
                  showToast("خطا در تایید فاکتور حامی: " + ((res && res.error) || "نامشخص"));
                }
              })
              .catch(function () {
                btnConfirm.disabled = false;
                showToast("خطا در ارتباط با سرور حامی");
              });
          };
          hActs.appendChild(btnConfirm);
        }
        if (hStatus !== "rejected") {
          var btnReject = el("button", "adm-btn adm-btn-sm adm-btn-danger", "✕ رد فاکتور حامی");
          btnReject.type = "button";
          btnReject.onclick = function () {
            openHamiRejectModal(ord);
          };
          hActs.appendChild(btnReject);
        }
        if (hStatus === "not_synced" || hStatus === "failed" || hStatus === "queued") {
          var btnResync = el("button", "adm-btn adm-btn-sm", hStatus === "not_synced" ? "↻ ارسال به حامی" : "↻ ارسال مجدد حامی");
          btnResync.type = "button";
          btnResync.onclick = function () {
            btnResync.disabled = true;
            bus
              .resyncHamiInvoice(cafeId, ord.id)
              .then(function (res) {
                btnResync.disabled = false;
                if (res && res.ok !== false) {
                  showToast("🧾 فاکتور سفارش #" + ord.code + " به حامی ارسال شد");
                  refreshHamiData(false);
                  renderMain();
                } else {
                  showToast("خطا در ارسال به حامی: " + ((res && res.error) || "نامشخص"));
                }
              })
              .catch(function () {
                btnResync.disabled = false;
                showToast("خطای ارتباط در ارسال مجدد");
              });
          };
          hActs.appendChild(btnResync);
        }
        if (hActs.childNodes.length) hBar.appendChild(hActs);
      }
      card.appendChild(hBar);
    }

    var foot = el("div", "adm-order-head");
    foot.style.borderBottom = "none";
    foot.style.paddingBottom = "0";
    foot.appendChild(el("strong", null, store.formatPrice(ord.totalPrice) + " " + curLabel));

    var acts = el("div", "adm-topbar-actions");
    if (bus) {
      if (sKey === "new") {
        var b1 = el("button", "adm-btn adm-btn-sm adm-btn-primary", "شروع آماده‌سازی");
        b1.onclick = function () { bus.updateStatus(ord.id, "preparing"); renderMain(); };
        acts.appendChild(b1);
      } else if (sKey === "preparing") {
        var b2 = el("button", "adm-btn adm-btn-sm adm-btn-success", "آماده تحویل");
        b2.onclick = function () { bus.updateStatus(ord.id, "ready"); renderMain(); };
        acts.appendChild(b2);
      } else if (sKey === "ready") {
        var b3 = el("button", "adm-btn adm-btn-sm adm-btn-primary", "تحویل شد");
        b3.onclick = function () { bus.updateStatus(ord.id, "served"); renderMain(); };
        acts.appendChild(b3);
      } else {
        var br = el("button", "adm-btn adm-btn-sm", "بازگردانی به جدید");
        br.onclick = function () { bus.updateStatus(ord.id, "new"); renderMain(); };
        acts.appendChild(br);

        var bd = el("button", "adm-btn adm-btn-sm adm-btn-danger", "حذف از صف");
        bd.onclick = function () { bus.removeOrder(ord.id); renderMain(); };
        acts.appendChild(bd);
      }

      if (sKey === "new" || sKey === "preparing") {
        var bc = el("button", "adm-btn adm-btn-sm adm-btn-danger", "لغو");
        bc.onclick = function () { bus.updateStatus(ord.id, "cancelled"); renderMain(); };
        acts.appendChild(bc);
      }
    }

    var printBtn = el("button", "adm-btn adm-btn-sm", "🖨️ چاپ");
    printBtn.type = "button";
    printBtn.onclick = function () { printSingleTicket(card); };
    acts.appendChild(printBtn);

    foot.appendChild(acts);
    card.appendChild(foot);
    return card;
  }

  /* ========= Walk-in / Barista POS Order Modal ========= */

  function openBaristaOrderModal(merged) {
    if (!bus) return;
    var curLabel = getCurrency(merged);
    var posCart = {};
    var searchQ = "";

    var selectable = [];
    merged.items.forEach(function (it) {
      if (it.hidden || !it.available) return;
      if (it.variants && it.variants.length) {
        it.variants.forEach(function (v, vi) {
          selectable.push({
            id: it.id + "_v" + vi,
            name: it.name,
            variant: v.label,
            price: store.parsePrice(v.price),
          });
        });
      } else {
        selectable.push({
          id: it.id,
          name: it.name,
          variant: "",
          price: store.parsePrice(it.price),
        });
      }
    });

    openModal(
      "ثبت سفارش حضوری در سیستم کافی شاپ",
      function (body) {
        var sInp = el("input", "adm-input");
        sInp.type = "search";
        sInp.placeholder = "جستجوی محصول منو...";
        sInp.style.marginBottom = "10px";
        body.appendChild(sInp);

        var grid = el("div", "adm-pos-grid");
        grid.style.marginBottom = "12px";
        body.appendChild(grid);

        var cartTitle = el("div", "adm-label", "اقلام انتخاب‌شده:");
        body.appendChild(cartTitle);
        var cartWrap = el("div", "adm-prod-list");
        cartWrap.style.marginBottom = "12px";
        body.appendChild(cartWrap);

        var totalLine = el("div", "adm-panel-head");
        totalLine.style.marginBottom = "10px";
        var totLbl = el("strong", null, "جمع کل: 0 " + curLabel);
        totalLine.appendChild(totLbl);
        body.appendChild(totalLine);

        var fGrid = el("div", "adm-form-grid");
        var fTbl = el("div", "adm-field");
        fTbl.appendChild(el("label", "adm-label", "شماره میز / کد پیگیری *"));
        var inTbl = el("input", "adm-input");
        inTbl.value = "میز ۱";
        fTbl.appendChild(inTbl);

        var fType = el("div", "adm-field");
        fType.appendChild(el("label", "adm-label", "نوع سفارش (حامی)"));
        var selType = el("select", "adm-select");
        [
          { v: "dine_in", l: "🍽️ سالن (داخل کافه)" },
          { v: "takeaway", l: "🛍️ بیرون‌بر" },
          { v: "delivery", l: "🛵 ارسال با پیک" },
        ].forEach(function (ot) {
          var o = el("option", null, ot.l);
          o.value = ot.v;
          selType.appendChild(o);
        });
        fType.appendChild(selType);

        var fCust = el("div", "adm-field");
        fCust.appendChild(el("label", "adm-label", "نام مشتری (اختیاری)"));
        var inCust = el("input", "adm-input");
        fCust.appendChild(inCust);

        var fPhone = el("div", "adm-field");
        fPhone.appendChild(el("label", "adm-label", "موبایل مشتری / باشگاه حامی"));
        var inPhone = el("input", "adm-input");
        inPhone.dir = "ltr";
        inPhone.placeholder = "0912...";
        fPhone.appendChild(inPhone);

        var fPay = el("div", "adm-field");
        fPay.appendChild(el("label", "adm-label", "روش پرداخت"));
        var selPay = el("select", "adm-select");
        [
          { v: "cash", l: "نقدی" },
          { v: "pos", l: "دستگاه کارتخوان (POS)" },
          { v: "online", l: "پرداخت آنلاین" },
          { v: "unpaid", l: "پرداخت در پایان / نامشخص" },
        ].forEach(function (pm) {
          var o = el("option", null, pm.l);
          o.value = pm.v;
          selPay.appendChild(o);
        });
        fPay.appendChild(selPay);

        var fDisc = el("div", "adm-field");
        fDisc.appendChild(el("label", "adm-label", "تخفیف (" + curLabel + ")"));
        var inDisc = el("input", "adm-input");
        inDisc.dir = "ltr";
        inDisc.value = "0";
        fDisc.appendChild(inDisc);

        var fStatus = el("div", "adm-field");
        fStatus.appendChild(el("label", "adm-label", "وضعیت اولیه"));
        var selSt = el("select", "adm-select");
        [
          { v: "new", l: "سفارش جدید (در صف)" },
          { v: "preparing", l: "در حال آماده‌سازی" },
          { v: "served", l: "تحویل فوری (تسویه‌شده)" },
        ].forEach(function (st) {
          var o = el("option", null, st.l);
          o.value = st.v;
          selSt.appendChild(o);
        });
        fStatus.appendChild(selSt);

        var fNotes = el("div", "adm-field");
        fNotes.appendChild(el("label", "adm-label", "یادداشت"));
        var inNotes = el("input", "adm-input");
        fNotes.appendChild(inNotes);

        [fTbl, fType, fCust, fPhone, fPay, fDisc, fStatus, fNotes].forEach(function (x) { fGrid.appendChild(x); });
        body.appendChild(fGrid);

        var errBox = el("div", "adm-error-box");
        body.appendChild(errBox);

        function redrawCart() {
          clear(cartWrap);
          var keys = Object.keys(posCart);
          var sum = 0;
          if (!keys.length) {
            cartWrap.appendChild(el("div", "adm-prod-meta", "روی محصولات بالا کلیک کنید تا اضافه شوند."));
          } else {
            keys.forEach(function (id) {
              var it = posCart[id];
              sum += it.price * it.qty;
              var row = el("div", "adm-prod-row");
              row.style.padding = "8px 10px";
              row.appendChild(el("div", null, it.name + (it.variant ? " (" + it.variant + ")" : "") + " — " + store.formatPrice(it.price * it.qty) + " " + curLabel));
              var ctrls = el("div", "adm-topbar-actions");
              var m = el("button", "adm-step-pm", "-");
              m.type = "button";
              m.onclick = function () {
                it.qty--;
                if (it.qty <= 0) delete posCart[id];
                redrawCart();
              };
              var q = el("span", null, String(it.qty));
              q.style.fontWeight = "800";
              var p = el("button", "adm-step-pm", "+");
              p.type = "button";
              p.onclick = function () {
                it.qty++;
                redrawCart();
              };
              ctrls.appendChild(m);
              ctrls.appendChild(q);
              ctrls.appendChild(p);
              row.appendChild(ctrls);
              cartWrap.appendChild(row);
            });
          }
          var discVal = store.parsePrice(inDisc.value);
          var cartItems = keys.map(function (id) { return posCart[id]; });
          var fin = bus && bus.computeOrderFinancials
            ? bus.computeOrderFinancials(cartItems, cafeId, selType.value, discVal)
            : { totalPrice: Math.max(0, sum - discVal), taxAmount: 0, serviceCharge: 0, packagingFee: 0, deliveryFee: 0 };
          var finSrv = fin.serviceCharge || fin.serviceChargeAmount || 0;
          var extraParts = [];
          if (fin.taxAmount) extraParts.push("مالیات " + store.formatPrice(fin.taxAmount));
          if (finSrv) extraParts.push("سرویس " + store.formatPrice(finSrv));
          if (fin.packagingFee) extraParts.push("بسته‌بندی " + store.formatPrice(fin.packagingFee));
          if (fin.deliveryFee) extraParts.push("پیک " + store.formatPrice(fin.deliveryFee));
          if (discVal) extraParts.push("تخفیف -" + store.formatPrice(discVal));
          totLbl.textContent =
            "جمع قابل پرداخت: " +
            store.formatPrice(fin.totalPrice) +
            " " +
            curLabel +
            (extraParts.length ? " (" + extraParts.join(" + ") + ")" : "");
        }

        selType.onchange = redrawCart;
        inDisc.oninput = redrawCart;

        function redrawGrid() {
          clear(grid);
          var q = normFa(searchQ);
          selectable.filter(function (s) {
            return !q || normFa(s.name + " " + s.variant).indexOf(q) !== -1;
          }).slice(0, 48).forEach(function (s) {
            var b = el("button", "adm-pos-item");
            b.type = "button";
            var nm = el("strong", null, s.name + (s.variant ? " (" + s.variant + ")" : ""));
            nm.style.fontSize = "0.8rem";
            var pr = el("span", "adm-prod-meta", store.formatPrice(s.price) + " " + curLabel);
            b.appendChild(nm);
            b.appendChild(pr);
            b.onclick = function () {
              if (!posCart[s.id]) posCart[s.id] = Object.assign({ qty: 0 }, s);
              posCart[s.id].qty++;
              redrawCart();
            };
            grid.appendChild(b);
          });
        }

        sInp.oninput = function () { searchQ = sInp.value; redrawGrid(); };
        redrawGrid();
        redrawCart();

        body._submit = function () {
          errBox.style.display = "none";
          var items = Object.keys(posCart).map(function (k) { return posCart[k]; });
          if (!items.length) {
            errBox.textContent = "لطفاً حداقل یک محصول انتخاب کنید.";
            errBox.style.display = "block";
            return false;
          }
          var tbl = inTbl.value.trim();
          if (!tbl) {
            errBox.textContent = "شماره میز یا کد سفارش را وارد کنید.";
            errBox.style.display = "block";
            return false;
          }
          var created = bus.addOrder({
            cafeId: cafeId,
            cafeName: merged.info.name || profile.siteTitle,
            currency: curLabel,
            orderType: selType.value,
            tableNumber: tbl,
            customerName: inCust.value.trim(),
            customerPhone: inPhone.value.trim(),
            paymentMethod: selPay.value,
            discountAmount: store.parsePrice(inDisc.value),
            notes: inNotes.value.trim(),
            items: items,
            status: selSt.value,
            source: "barista",
          });
          if (created) {
            seenOrderIds[created.id] = true;
            refreshCachedLedger();
            showToast("سفارش #" + created.code + " ثبت و در آرشیو فروش ذخیره شد");
            renderMain();
            return true;
          }
          return false;
        };
      },
      function (foot, close) {
        var cBtn = el("button", "adm-btn", "انصراف");
        cBtn.type = "button";
        cBtn.onclick = close;
        var okBtn = el("button", "adm-btn adm-btn-primary", "ثبت سفارش در سیستم");
        okBtn.type = "button";
        okBtn.onclick = function () {
          if (document.getElementById("admModalBody")._submit()) close();
        };
        foot.appendChild(cBtn);
        foot.appendChild(okBtn);
      }
    );
  }

  /* ========= Tab Renderers ========= */

  function renderDashboard(root, merged) {
    var curLabel = getCurrency(merged);
    if (store.isDefaultPin(cafeId)) {
      var secWarn = el("div", "adm-sec-banner");
      secWarn.appendChild(el("span", null, "⚠️ پین ورود هنوز روی حالت پیش‌فرض (1234) است. برای امنیت پنل باریستا، پین اختصاصی تنظیم کنید."));
      var goPinBtn = el("button", "adm-btn adm-btn-sm adm-btn-danger", "تغییر پین همین حالا");
      goPinBtn.type = "button";
      goPinBtn.onclick = function () { switchTab("settings"); };
      secWarn.appendChild(goPinBtn);
      root.appendChild(secWarn);
    }

    var orders = bus ? bus.getOrders(cafeId) : [];
    var activeOrders = orders.filter(function (o) { return o.status === "new" || o.status === "preparing" || o.status === "ready"; });
    var todayKey = bus ? bus.getLocalDateKey(new Date()) : "";
    var todayStats = bus ? bus.computeDayStats(cachedLedger.days && cachedLedger.days[todayKey]) : { totalRevenue: 0, orderCount: 0, itemCount: 0, itemsBreakdown: [] };
    var allStats = bus ? bus.computeAllTimeStats(cachedLedger) : { totalRevenue: 0, totalOrders: 0, daysCount: 0 };

    var visibleItems = merged.items.filter(function (it) { return !it.hidden; });
    var unavailItems = visibleItems.filter(function (it) { return !it.available; });

    var kpis = el("div", "adm-kpi-grid");
    [
      {
        label: "سفارش‌های فعال سیستم کافی شاپ",
        value: String(activeOrders.length),
        sub: activeOrders.length ? "نیاز به آماده‌سازی / تحویل" : "صف سفارش‌ها خالی است",
      },
      {
        label: "درآمد امروز (" + (bus ? bus.formatShamsiShort(todayKey) : "") + ")",
        value: store.formatPrice(todayStats.totalRevenue) + " " + curLabel,
        sub: todayStats.orderCount + " سفارش • " + todayStats.itemCount + " قلم",
      },
      {
        label: "درآمد کل همیشگی (آرشیو روزانه)",
        value: store.formatPrice(allStats.totalRevenue) + " " + curLabel,
        sub: allStats.totalOrders + " سفارش در " + allStats.daysCount + " روز ثبت‌شده",
      },
      {
        label: "وضعیت موجودی منو",
        value: String(visibleItems.length - unavailItems.length) + " از " + String(visibleItems.length),
        sub: unavailItems.length ? unavailItems.length + " محصول ناموجود (مهرخورده)" : "همه محصولات موجود هستند",
      },
    ].forEach(function (k) {
      var c = el("div", "adm-kpi-card");
      c.appendChild(el("div", "adm-kpi-label", k.label));
      c.appendChild(el("div", "adm-kpi-value", k.value));
      c.appendChild(el("div", "adm-kpi-sub", k.sub));
      kpis.appendChild(c);
    });
    root.appendChild(kpis);

    var quick = el("div", "adm-panel");
    var qHead = el("div", "adm-panel-head");
    qHead.appendChild(el("h3", "adm-panel-title", "عملیات سریع باریستا"));
    quick.appendChild(qHead);

    var qRow = el("div", "adm-topbar-actions");
    var posBtn = el("button", "adm-btn adm-btn-primary", "+ ثبت سفارش حضوری");
    posBtn.type = "button";
    posBtn.onclick = function () { openBaristaOrderModal(merged); };

    var addBtn = el("button", "adm-btn", "+ افزودن محصول جدید");
    addBtn.type = "button";
    addBtn.onclick = function () { openProductModal(null, merged); };

    var bulkBtn = el("button", "adm-btn", "تغییر گروهی قیمت");
    bulkBtn.type = "button";
    bulkBtn.onclick = function () { openBulkPriceModal(merged); };

    var salesBtn = el("button", "adm-btn", "گزارش فروش روزانه و همیشگی");
    salesBtn.type = "button";
    salesBtn.onclick = function () { switchTab("sales"); };

    var menuLink = el("a", "adm-btn", "مشاهده منوی زنده ↗");
    menuLink.href = profile.menuUrl;
    menuLink.target = "_blank";

    [posBtn, addBtn, bulkBtn, salesBtn, menuLink].forEach(function (n) { qRow.appendChild(n); });
    quick.appendChild(qRow);
    root.appendChild(quick);

    if (todayStats.itemsBreakdown.length) {
      var topPanel = el("div", "adm-panel");
      var tHead = el("div", "adm-panel-head");
      tHead.appendChild(el("h3", "adm-panel-title", "پرفروش‌ترین محصولات امروز"));
      var fullSalesBtn = el("button", "adm-btn adm-btn-sm", "مشاهده آرشیو کامل ↗");
      fullSalesBtn.type = "button";
      fullSalesBtn.onclick = function () { switchTab("sales"); };
      tHead.appendChild(fullSalesBtn);
      topPanel.appendChild(tHead);

      var list = el("div", "adm-prod-list");
      todayStats.itemsBreakdown.slice(0, 5).forEach(function (it, idx) {
        var r = el("div", "adm-prod-row");
        r.style.padding = "9px 12px";
        r.appendChild(el("div", null, (idx + 1) + ". " + it.name + (it.variant ? " (" + it.variant + ")" : "")));
        r.appendChild(el("div", "adm-prod-meta", it.qty + " عدد  •  " + store.formatPrice(it.revenue) + " " + curLabel));
        list.appendChild(r);
      });
      topPanel.appendChild(list);
      root.appendChild(topPanel);
    }

    var recent = el("div", "adm-panel");
    var rHead = el("div", "adm-panel-head");
    rHead.appendChild(el("h3", "adm-panel-title", "آخرین سفارش‌های سیستم کافی شاپ"));
    var allOrdBtn = el("button", "adm-btn adm-btn-sm", "مدیریت همه سفارش‌ها");
    allOrdBtn.type = "button";
    allOrdBtn.onclick = function () { switchTab("orders"); };
    rHead.appendChild(allOrdBtn);
    recent.appendChild(rHead);

    if (!orders.length) {
      recent.appendChild(el("div", "adm-empty", "هنوز سفارشی در صف سیستم کافی شاپ ثبت نشده است."));
    } else {
      var grid = el("div", "adm-orders-grid");
      orders.slice(0, 6).forEach(function (ord) { grid.appendChild(buildOrderCard(ord, merged)); });
      recent.appendChild(grid);
    }
    root.appendChild(recent);
  }

  function renderOrders(root, merged) {
    var topPanel = el("div", "adm-panel");
    var pHead = el("div", "adm-panel-head");
    pHead.appendChild(el("h3", "adm-panel-title", "دریافت زنده سفارش‌ها — سیستم کافی شاپ"));

    var headBtns = el("div", "adm-topbar-actions");
    var posBtn = el("button", "adm-btn adm-btn-sm adm-btn-primary", "+ ثبت سفارش حضوری");
    posBtn.type = "button";
    posBtn.onclick = function () { openBaristaOrderModal(merged); };

    var testSoundBtn = el("button", "adm-btn adm-btn-sm", soundEnabled ? "🔔 تست صدای زنگ" : "🔕 صدا خاموش است");
    testSoundBtn.type = "button";
    testSoundBtn.onclick = function () {
      if (!soundEnabled) {
        soundEnabled = true;
        renderMain();
      }
      playChime();
      showToast("صدای هشدار سفارش فعال است");
    };
    headBtns.appendChild(posBtn);
    headBtns.appendChild(testSoundBtn);
    pHead.appendChild(headBtns);
    topPanel.appendChild(pHead);

    var swWrap = el("label", "adm-switch");
    var sw = el("input");
    sw.type = "checkbox";
    sw.checked = cfg.ordering.enabled !== false;
    sw.addEventListener("change", function () {
      mutateAndSave(function (c) {
        c.ordering = { enabled: sw.checked };
      }, sw.checked ? "ثبت سفارش آنلاین در منو فعال شد" : "ثبت سفارش آنلاین در منو غیرفعال شد");
    });
    swWrap.appendChild(sw);
    swWrap.appendChild(el("span", null, "امکان ثبت سفارش از منوی مشتری فعال باشد"));
    topPanel.appendChild(swWrap);
    root.appendChild(topPanel);

    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "فیش‌های سفارش (" + (merged.info.name || profile.siteTitle) + ")"));

    var filters = el("div", "adm-topbar-actions");
    [
      { id: "active", label: "سفارش‌های فعال" },
      { id: "all", label: "همه" },
      { id: "new", label: "جدید" },
      { id: "preparing", label: "در حال آماده‌سازی" },
      { id: "ready", label: "آماده تحویل" },
      { id: "done", label: "تحویل / لغو" },
    ].forEach(function (f) {
      var b = el("button", "adm-btn adm-btn-sm" + (orderStatusFilter === f.id ? " adm-btn-primary" : ""), f.label);
      b.type = "button";
      b.onclick = function () { orderStatusFilter = f.id; renderMain(); };
      filters.appendChild(b);
    });

    if (bus) {
      var clrBtn = el("button", "adm-btn adm-btn-sm adm-btn-danger", "پاک کردن صف نمایش");
      clrBtn.title = "صف نمایش را خالی می‌کند؛ آرشیو فروش روزانه دست‌نخورده باقی می‌ماند";
      clrBtn.onclick = function () {
        openModal(
          "پاک کردن صف نمایش سفارش‌ها",
          function (body) {
            body.appendChild(el("p", null, "فیش‌های فعلی از صف نمایش پاک می‌شوند، اما تاریخچه فروش روزانه و درآمد کل در بخش «فروش روزانه و آرشیو» برای همیشه حفظ خواهد شد."));
          },
          function (foot, close) {
            var c = el("button", "adm-btn", "انصراف");
            c.onclick = close;
            var y = el("button", "adm-btn adm-btn-danger", "تأیید و پاک کردن صف");
            y.onclick = function () {
              bus.clearOrders(cafeId);
              close();
              showToast("صف نمایش پاک شد (آرشیو فروش روزانه حفظ شد)");
              renderMain();
            };
            foot.appendChild(c);
            foot.appendChild(y);
          }
        );
      };
      filters.appendChild(clrBtn);
    }
    head.appendChild(filters);
    panel.appendChild(head);

    var all = bus ? bus.getOrders(cafeId) : [];
    var filtered = all.filter(function (o) {
      if (orderStatusFilter === "all") return true;
      if (orderStatusFilter === "active") return o.status === "new" || o.status === "preparing" || o.status === "ready";
      if (orderStatusFilter === "done") return o.status === "served" || o.status === "cancelled";
      return o.status === orderStatusFilter;
    });

    if (!filtered.length) {
      panel.appendChild(el("div", "adm-empty", "فیشی در این وضعیت وجود ندارد. سفارش‌های جدید مشتریان به محض ثبت به‌صورت خودکار اینجا ظاهر می‌شوند."));
    } else {
      var grid = el("div", "adm-orders-grid");
      filtered.forEach(function (ord) { grid.appendChild(buildOrderCard(ord, merged)); });
      panel.appendChild(grid);
    }
    root.appendChild(panel);
  }

  /* ========= Forever Daily Sales Ledger Renderer ========= */

  function refreshCachedLedger(callback) {
    if (!bus) return;
    cachedLedger = bus.getLedger(cafeId);
    if (typeof bus.getLedgerAsync === "function") {
      bus.getLedgerAsync(cafeId).then(function (mergedLedger) {
        cachedLedger = mergedLedger || cachedLedger;
        if (typeof callback === "function") callback(cachedLedger);
      });
    }
  }

  function renderSales(root, merged) {
    if (!bus) return;
    var curLabel = getCurrency(merged);
    var ledger = cachedLedger || bus.getLedger(cafeId);
    var allStats = bus.computeAllTimeStats(ledger);
    var todayKey = bus.getLocalDateKey(new Date());
    var yestDate = new Date();
    yestDate.setDate(yestDate.getDate() - 1);
    var yestKey = bus.getLocalDateKey(yestDate);

    // Ensure selected date is initialized
    if (!salesSelection.dateKey) salesSelection.dateKey = todayKey;

    var kpis = el("div", "adm-kpi-grid");
    [
      { label: "درآمد کل همیشگی (تمام روزها)", value: store.formatPrice(allStats.totalRevenue) + " " + curLabel, sub: allStats.daysCount + " روز دارای فروش" },
      { label: "مجموع سفارش‌های موفق", value: String(allStats.totalOrders), sub: allStats.cancelledOrders ? allStats.cancelledOrders + " مورد لغوشده" : "بدون لغو" },
      { label: "مجموع اقلام فروخته‌شده", value: String(allStats.totalItems), sub: "تعداد کل آیتم‌های سفارش‌ها" },
      { label: "میانگین مبلغ هر سفارش", value: store.formatPrice(allStats.avgOrder) + " " + curLabel, sub: "آرشیو دائمی در مرورگر + IndexedDB" },
    ].forEach(function (k) {
      var c = el("div", "adm-kpi-card");
      c.appendChild(el("div", "adm-kpi-label", k.label));
      c.appendChild(el("div", "adm-kpi-value", k.value));
      c.appendChild(el("div", "adm-kpi-sub", k.sub));
      kpis.appendChild(c);
    });
    root.appendChild(kpis);

    // Chart + Range selector panel
    var chartPanel = el("div", "adm-panel");
    var cHead = el("div", "adm-panel-head");
    cHead.appendChild(el("h3", "adm-panel-title", "نمودار درآمد روزانه و انتخاب بازه"));

    var rangeActs = el("div", "adm-topbar-actions");
    [
      { id: "today", label: "امروز", apply: function () { salesSelection = { mode: "day", dateKey: todayKey }; } },
      { id: "yesterday", label: "دیروز", apply: function () { salesSelection = { mode: "day", dateKey: yestKey }; } },
      { id: "last7", label: "۷ روز اخیر", apply: function () { salesSelection = { mode: "last7", dateKey: todayKey }; } },
      { id: "last30", label: "۳۰ روز اخیر", apply: function () { salesSelection = { mode: "last30", dateKey: todayKey }; } },
      { id: "all", label: "کل تاریخچه همیشگی", apply: function () { salesSelection = { mode: "all", dateKey: "" }; } },
    ].forEach(function (btnDef) {
      var isAct =
        (btnDef.id === "today" && salesSelection.mode === "day" && salesSelection.dateKey === todayKey) ||
        (btnDef.id === "yesterday" && salesSelection.mode === "day" && salesSelection.dateKey === yestKey) ||
        (btnDef.id === salesSelection.mode && btnDef.id !== "today" && btnDef.id !== "yesterday");
      var b = el("button", "adm-btn adm-btn-sm" + (isAct ? " adm-btn-primary" : ""), btnDef.label);
      b.type = "button";
      b.onclick = function () { btnDef.apply(); renderMain(); };
      rangeActs.appendChild(b);
    });
    cHead.appendChild(rangeActs);
    chartPanel.appendChild(cHead);

    var recentSummaries = allStats.daySummaries.slice(0, 21).reverse();
    if (!recentSummaries.length) {
      chartPanel.appendChild(el("div", "adm-empty", "هنوز هیچ فروشی ثبت نشده است. با ثبت اولین سفارش از منو یا بخش حضوری، آمار روز به روز اینجا برای همیشه ذخیره می‌شود."));
    } else {
      var maxRev = Math.max.apply(null, recentSummaries.map(function (d) { return d.totalRevenue; }).concat([1]));
      var chartBox = el("div", "adm-chart-box");
      recentSummaries.forEach(function (d) {
        var col = el("button", "adm-chart-col" + (salesSelection.mode === "day" && salesSelection.dateKey === d.date ? " is-active" : ""));
        col.type = "button";
        col.title = bus.formatShamsiDate(d.date) + " — " + store.formatPrice(d.totalRevenue) + " " + curLabel + " (" + d.orderCount + " سفارش)";
        var bw = el("div", "adm-chart-bar-wrap");
        var bar = el("div", "adm-chart-bar");
        var pct = d.totalRevenue > 0 ? Math.max(8, Math.round((d.totalRevenue / maxRev) * 100)) : 4;
        bar.style.height = pct + "%";
        bw.appendChild(bar);
        col.appendChild(bw);
        col.appendChild(el("span", "adm-chart-lbl", bus.formatShamsiShort(d.date).slice(5)));
        col.onclick = function () {
          salesSelection = { mode: "day", dateKey: d.date };
          renderMain();
        };
        chartBox.appendChild(col);
      });
      chartPanel.appendChild(chartBox);
    }

    // Export & Backup Bar
    var expBar = el("div", "adm-topbar-actions");
    expBar.style.marginTop = "12px";

    var csvDayBtn = el("button", "adm-btn adm-btn-sm", "📥 خروجی اکسل روز انتخابی (CSV)");
    csvDayBtn.type = "button";
    csvDayBtn.onclick = function () {
      var target = salesSelection.mode === "day" ? salesSelection.dateKey : "all";
      var csv = bus.exportLedgerCsv(cafeId, target, ledger);
      downloadFile(cafeId + "-sales-" + target + ".csv", csv, "text/csv;charset=utf-8");
      showToast("فایل اکسل CSV دانلود شد");
    };

    var csvAllBtn = el("button", "adm-btn adm-btn-sm", "📥 خروجی کل آرشیو (CSV)");
    csvAllBtn.type = "button";
    csvAllBtn.onclick = function () {
      var csv = bus.exportLedgerCsv(cafeId, "all", ledger);
      downloadFile(cafeId + "-sales-all-time.csv", csv, "text/csv;charset=utf-8");
      showToast("فایل اکسل کل تاریخچه دانلود شد");
    };

    var bkLedgerBtn = el("button", "adm-btn adm-btn-sm", "💾 بکاپ JSON آرشیو فروش");
    bkLedgerBtn.type = "button";
    bkLedgerBtn.onclick = function () {
      downloadFile(cafeId + "-sales-ledger-forever.json", JSON.stringify({
        type: "cafe_forever_sales_ledger",
        version: 2,
        cafeId: cafeId,
        exportedAt: new Date().toISOString(),
        ledger: ledger,
      }, null, 2), "application/json;charset=utf-8");
      showToast("بکاپ آرشیو فروش دانلود شد");
    };

    var impInp = el("input");
    impInp.type = "file";
    impInp.accept = ".json,application/json";
    impInp.style.display = "none";
    var impLedgerBtn = el("button", "adm-btn adm-btn-sm", "📤 ادغام / بازیابی آرشیو (JSON)");
    impLedgerBtn.type = "button";
    impLedgerBtn.onclick = function () { impInp.click(); };
    impInp.onchange = function () {
      var f = impInp.files && impInp.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function (ev) {
        var res = bus.importMergeLedgerJson(cafeId, ev.target.result);
        if (res) {
          cachedLedger = res;
          showToast("آرشیو فروش با موفقیت ادغام و ذخیره شد");
          renderMain();
        } else {
          showToast("فایل آرشیو معتبر نیست");
        }
      };
      rd.readAsText(f);
    };

    [csvDayBtn, csvAllBtn, bkLedgerBtn, impLedgerBtn, impInp].forEach(function (x) { expBar.appendChild(x); });
    chartPanel.appendChild(expBar);
    root.appendChild(chartPanel);

    // Determine stats for selected day or range
    var selectedTitle = "";
    var selectedStats = null;
    if (salesSelection.mode === "day") {
      selectedTitle = bus.formatShamsiDate(salesSelection.dateKey) + (salesSelection.dateKey === todayKey ? " (امروز)" : "");
      selectedStats = bus.computeDayStats(ledger.days && ledger.days[salesSelection.dateKey]);
    } else if (salesSelection.mode === "last7" || salesSelection.mode === "last30") {
      var daysBack = salesSelection.mode === "last7" ? 7 : 30;
      var keys = [];
      for (var dOff = 0; dOff < daysBack; dOff++) {
        var dt = new Date();
        dt.setDate(dt.getDate() - dOff);
        keys.push(bus.getLocalDateKey(dt));
      }
      selectedTitle = salesSelection.mode === "last7" ? "جمع ۷ روز اخیر" : "جمع ۳۰ روز اخیر";
      selectedStats = bus.computeRangeStats(ledger, keys);
    } else {
      selectedTitle = "کل تاریخچه همیشگی";
      selectedStats = bus.computeRangeStats(ledger, allStats.sortedDays);
    }

    var layout = el("div", "adm-sales-layout");

    // Left column: Recorded Days List
    var daysPanel = el("div", "adm-panel");
    var dHead = el("div", "adm-panel-head");
    dHead.appendChild(el("h3", "adm-panel-title", "روزهای ثبت‌شده (" + allStats.daysCount + ")"));
    daysPanel.appendChild(dHead);

    var dList = el("div", "adm-days-list");
    if (!allStats.daySummaries.length) {
      dList.appendChild(el("div", "adm-prod-meta", "هنوز روزی ثبت نشده است."));
    } else {
      allStats.daySummaries.forEach(function (ds) {
        var isSel = salesSelection.mode === "day" && salesSelection.dateKey === ds.date;
        var btn = el("button", "adm-day-btn" + (isSel ? " is-active" : ""));
        btn.type = "button";
        var top = el("div", null, bus.formatShamsiShort(ds.date) + (ds.date === todayKey ? " (امروز)" : ""));
        top.style.fontWeight = "800";
        top.style.fontSize = "0.84rem";
        var sub = el("div", "adm-prod-meta", ds.orderCount + " سفارش  •  " + store.formatPrice(ds.totalRevenue) + " " + curLabel);
        btn.appendChild(top);
        btn.appendChild(sub);
        btn.onclick = function () {
          salesSelection = { mode: "day", dateKey: ds.date };
          renderMain();
        };
        dList.appendChild(btn);
      });
    }
    daysPanel.appendChild(dList);
    layout.appendChild(daysPanel);

    // Right column: Detailed Breakdown for Selection
    var detailCol = el("div");

    var summaryPanel = el("div", "adm-panel");
    var sHead = el("div", "adm-panel-head");
    sHead.appendChild(el("h3", "adm-panel-title", "گزارش فروش: " + selectedTitle));
    sHead.appendChild(el("span", "adm-badge adm-badge--ready", store.formatPrice(selectedStats.totalRevenue) + " " + curLabel));
    summaryPanel.appendChild(sHead);

    var miniStats = el("div", "adm-kpi-grid");
    miniStats.style.marginBottom = "14px";
    [
      { l: "درآمد این بازه", v: store.formatPrice(selectedStats.totalRevenue) + " " + curLabel },
      { l: "تعداد سفارش موفق", v: String(selectedStats.orderCount) + (selectedStats.cancelledCount ? " (+" + selectedStats.cancelledCount + " لغو)" : "") },
      { l: "تعداد کل اقلام فروخته‌شده", v: String(selectedStats.itemCount) },
    ].forEach(function (ms) {
      var kc = el("div", "adm-kpi-card");
      kc.style.padding = "12px";
      kc.appendChild(el("div", "adm-kpi-label", ms.l));
      kc.appendChild(el("div", "adm-kpi-value", ms.v));
      kc.lastChild.style.fontSize = "1.1rem";
      miniStats.appendChild(kc);
    });
    summaryPanel.appendChild(miniStats);

    summaryPanel.appendChild(el("h4", "adm-panel-title", "لیست محصولات فروخته‌شده"));
    summaryPanel.lastChild.style.margin = "8px 0 10px";

    if (!selectedStats.itemsBreakdown.length) {
      summaryPanel.appendChild(el("div", "adm-empty", "در این بازه محصول فروخته‌شده‌ای ثبت نشده است."));
    } else {
      var tWrap = el("div", "adm-table-wrap");
      var tbl = el("table", "adm-table");
      var thead = el("thead");
      var hr = el("tr");
      ["#", "نام محصول", "تعداد", "قیمت واحد", "جمع فروش", "سهم"].forEach(function (h) {
        hr.appendChild(el("th", null, h));
      });
      thead.appendChild(hr);
      tbl.appendChild(thead);

      var tbody = el("tbody");
      selectedStats.itemsBreakdown.forEach(function (it, idx) {
        var pct = selectedStats.totalRevenue > 0 ? Math.round((it.revenue / selectedStats.totalRevenue) * 100) : 0;
        var tr = el("tr");
        tr.appendChild(el("td", null, String(idx + 1)));
        tr.appendChild(el("td", null, it.name + (it.variant ? " (" + it.variant + ")" : "")));
        tr.appendChild(el("td", null, String(it.qty)));
        tr.appendChild(el("td", null, store.formatPrice(it.unitPrice) + " " + curLabel));
        var tdRev = el("td", null, store.formatPrice(it.revenue) + " " + curLabel);
        tdRev.style.fontWeight = "800";
        tr.appendChild(tdRev);

        var tdShare = el("td");
        var track = el("span", "adm-share-track");
        var fill = el("div", "adm-share-fill");
        fill.style.width = Math.max(4, pct) + "%";
        track.appendChild(fill);
        tdShare.appendChild(track);
        tdShare.appendChild(document.createTextNode(" " + pct + "%"));
        tr.appendChild(tdShare);
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody);
      tWrap.appendChild(tbl);
      summaryPanel.appendChild(tWrap);
    }
    detailCol.appendChild(summaryPanel);

    // Orders list inside selected period
    var ordHistPanel = el("div", "adm-panel");
    var oHead = el("div", "adm-panel-head");
    oHead.appendChild(el("h3", "adm-panel-title", "ریز فیش‌های ثبت‌شده (" + selectedStats.orders.length + ")"));
    ordHistPanel.appendChild(oHead);
    if (!selectedStats.orders.length) {
      ordHistPanel.appendChild(el("div", "adm-empty", "سفارشی برای این بازه ثبت نشده است."));
    } else {
      var oList = el("div", "adm-prod-list");
      selectedStats.orders.slice(0, 60).forEach(function (ord) {
        var r = el("div", "adm-prod-row");
        var left = el("div");
        var title = el("div", "adm-prod-name");
        var bdi = el("bdi", null, "#" + ord.code);
        bdi.dir = "ltr";
        title.appendChild(bdi);
        title.appendChild(document.createTextNode(" — " + (ord.tableNumber || "بدون میز") + " • " + formatFaTime(ord.createdAt) + " (" + bus.formatShamsiShort(bus.getLocalDateKey(ord.createdAt)) + ")"));
        left.appendChild(title);

        var itemsSummary = (ord.items || []).map(function (it) {
          return it.qty + "× " + it.name + (it.variant ? " (" + it.variant + ")" : "");
        }).join("، ");
        left.appendChild(el("div", "adm-prod-meta", itemsSummary));
        r.appendChild(left);

        var right = el("div", "adm-topbar-actions");
        right.appendChild(el("span", "adm-badge adm-badge--" + (ord.status || "new"), bus.getStatusLabel(ord.status, "fa")));
        right.appendChild(el("strong", null, store.formatPrice(ord.totalPrice) + " " + (ord.currency || curLabel)));
        r.appendChild(right);
        oList.appendChild(r);
      });
      ordHistPanel.appendChild(oList);
    }
    detailCol.appendChild(ordHistPanel);

    layout.appendChild(detailCol);
    root.appendChild(layout);
  }

  /* ========= Products Management ========= */

  function renderProducts(root, merged) {
    var curLabel = getCurrency(merged);
    var step = getPriceStep();
    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "مدیریت کامل محصولات (" + merged.items.length + " آیتم)"));

    var headActs = el("div", "adm-topbar-actions");
    var restockBtn = el("button", "adm-btn adm-btn-sm adm-btn-success", "✓ موجود کردن همه ناموجودها");
    restockBtn.type = "button";
    restockBtn.onclick = function () {
      mutateAndSave(function (c) {
        c.itemOverrides = c.itemOverrides || {};
        merged.items.forEach(function (it) {
          if (!it.available) {
            if (it.isCustom) {
              c.customItems = (c.customItems || []).map(function (ci) {
                return ci.id === it.id ? Object.assign({}, ci, { available: true }) : ci;
              });
            } else {
              c.itemOverrides[it.id] = Object.assign({}, c.itemOverrides[it.id] || {}, { available: true });
            }
          }
        });
      }, "همه محصولات ناموجود مجدداً موجود شدند");
    };

    var bulkBtn = el("button", "adm-btn adm-btn-sm", "تغییر گروهی قیمت");
    bulkBtn.type = "button";
    bulkBtn.onclick = function () { openBulkPriceModal(merged); };

    var addBtn = el("button", "adm-btn adm-btn-sm adm-btn-primary", "+ افزودن محصول جدید");
    addBtn.type = "button";
    addBtn.onclick = function () { openProductModal(null, merged); };

    headActs.appendChild(restockBtn);
    headActs.appendChild(bulkBtn);
    headActs.appendChild(addBtn);
    head.appendChild(headActs);
    panel.appendChild(head);

    var tb = el("div", "adm-toolbar");
    var searchInp = el("input", "adm-input");
    searchInp.type = "search";
    searchInp.placeholder = "جستجوی نام محصول، نام انگلیسی یا توضیحات...";
    searchInp.value = productFilters.search;

    var catSel = el("select", "adm-select");
    catSel.appendChild(el("option", null, "همه دسته‌بندی‌ها")).value = "all";
    merged.categories.forEach(function (c) {
      var op = el("option", null, c.name + (c.hidden ? " (مخفی)" : ""));
      op.value = c.id;
      catSel.appendChild(op);
    });
    catSel.value = productFilters.category;

    var stSel = el("select", "adm-select");
    [
      { v: "all", l: "همه وضعیت‌ها" },
      { v: "available", l: "فقط موجود" },
      { v: "unavailable", l: "ناموجود (مهرخورده)" },
      { v: "hidden", l: "مخفی شده" },
      { v: "custom", l: "افزوده‌شده توسط ادمین" },
    ].forEach(function (s) {
      var op = el("option", null, s.l);
      op.value = s.v;
      stSel.appendChild(op);
    });
    stSel.value = productFilters.status;

    tb.appendChild(searchInp);
    tb.appendChild(catSel);
    tb.appendChild(stSel);
    panel.appendChild(tb);

    var listWrap = el("div", "adm-prod-list");
    panel.appendChild(listWrap);

    function drawList() {
      clear(listWrap);
      var q = normFa(productFilters.search);
      var rows = merged.items.filter(function (it) {
        if (productFilters.category !== "all" && it.categoryId !== productFilters.category) return false;
        if (productFilters.status === "available" && (it.hidden || !it.available)) return false;
        if (productFilters.status === "unavailable" && it.available) return false;
        if (productFilters.status === "hidden" && !it.hidden) return false;
        if (productFilters.status === "custom" && !it.isCustom) return false;
        if (!q) return true;
        return normFa(it.name + " " + it.enName + " " + it.description).indexOf(q) !== -1;
      });

      if (!rows.length) {
        listWrap.appendChild(el("div", "adm-empty", "محصولی با این فیلتر پیدا نشد."));
        return;
      }

      rows.forEach(function (it) {
        var rowCls = "adm-prod-row" + (it.hidden ? " is-hidden-item" : "") + (!it.available ? " is-unavail-item" : "");
        var row = el("div", rowCls);
        var main = el("div", "adm-prod-main");

        var thumbBtn = el("button", "adm-thumb-btn");
        thumbBtn.type = "button";
        thumbBtn.title = "تغییر عکس و مشخصات «" + it.name + "»";
        var thumb = el("img", "adm-prod-thumb");
        thumb.src = toPreviewImgSrc(it.image);
        thumb.alt = it.name;
        thumbBtn.appendChild(thumb);
        thumbBtn.appendChild(el("span", "adm-thumb-cam", "📷 عکس"));
        thumbBtn.onclick = function () { openProductModal(it, merged); };
        main.appendChild(thumbBtn);

        var infoBox = el("div");
        infoBox.style.minWidth = "0";
        var nm = el("div", "adm-prod-name", it.name);
        if (!it.available) {
          nm.appendChild(document.createTextNode(" "));
          nm.appendChild(el("span", "adm-badge adm-badge--danger", "ناموجود"));
        }
        if (it.isCustom) {
          nm.appendChild(document.createTextNode(" "));
          nm.appendChild(el("span", "adm-badge adm-badge--warn", "جدید"));
        }
        infoBox.appendChild(nm);
        var catObj = merged.catsMap[it.categoryId];
        var metaText = (catObj ? catObj.name : it.categoryId) + " • " + (it.variants && it.variants.length ? it.variants.length + " گزینه قیمتی" : store.formatPrice(it.price) + " " + curLabel);
        infoBox.appendChild(el("div", "adm-prod-meta", metaText));
        main.appendChild(infoBox);
        row.appendChild(main);

        var ctrls = el("div", "adm-prod-ctrls");

        if (!it.variants || !it.variants.length) {
          var pWrap = el("div", "adm-price-stepper");
          var minusP = el("button", "adm-step-pm", "-");
          minusP.type = "button";
          minusP.title = "کاهش قیمت (" + store.formatPrice(step) + ")";
          var pInp = el("input", "adm-input");
          pInp.type = "text";
          pInp.value = String(it.price);
          pInp.setAttribute("aria-label", "قیمت " + it.name);
          var plusP = el("button", "adm-step-pm", "+");
          plusP.type = "button";
          plusP.title = "افزایش قیمت (" + store.formatPrice(step) + ")";

          minusP.onclick = function () {
            var cur = store.parsePrice(pInp.value);
            var nxt = Math.max(0, cur - step);
            pInp.value = String(nxt);
            updateItemField(it, { price: nxt }, "قیمت «" + it.name + "» به " + store.formatPrice(nxt) + " کاهش یافت");
          };
          plusP.onclick = function () {
            var cur = store.parsePrice(pInp.value);
            var nxt = cur + step;
            pInp.value = String(nxt);
            updateItemField(it, { price: nxt }, "قیمت «" + it.name + "» به " + store.formatPrice(nxt) + " افزایش یافت");
          };
          pInp.onkeydown = function (e) {
            if (e.key === "Enter") {
              e.preventDefault();
              var np = store.parsePrice(pInp.value);
              updateItemField(it, { price: np }, "قیمت «" + it.name + "» ذخیره شد");
            }
          };

          var saveP = el("button", "adm-btn adm-btn-sm", "ذخیره");
          saveP.type = "button";
          saveP.onclick = function () {
            var newPrice = store.parsePrice(pInp.value);
            updateItemField(it, { price: newPrice }, "قیمت «" + it.name + "» ذخیره شد");
          };

          pWrap.appendChild(minusP);
          pWrap.appendChild(pInp);
          pWrap.appendChild(plusP);
          ctrls.appendChild(pWrap);
          ctrls.appendChild(saveP);
        } else {
          var varEditBtn = el("button", "adm-btn adm-btn-sm", "قیمت گزینه‌ها");
          varEditBtn.type = "button";
          varEditBtn.onclick = function () { openProductModal(it, merged); };
          ctrls.appendChild(varEditBtn);
        }

        var avLbl = el("label", "adm-switch adm-switch--stock");
        var avChk = el("input");
        avChk.type = "checkbox";
        avChk.checked = it.available;
        avChk.onchange = function () {
          updateItemField(it, { available: avChk.checked }, avChk.checked ? "محصول موجود شد" : "مهر ناموجود روی محصول زده شد");
        };
        avLbl.appendChild(avChk);
        avLbl.appendChild(el("span", null, it.available ? "موجود" : "ناموجود"));
        ctrls.appendChild(avLbl);

        var visLbl = el("label", "adm-switch");
        var visChk = el("input");
        visChk.type = "checkbox";
        visChk.checked = !it.hidden;
        visChk.onchange = function () {
          updateItemField(it, { hidden: !visChk.checked }, visChk.checked ? "نمایش محصول فعال شد" : "محصول مخفی شد");
        };
        visLbl.appendChild(visChk);
        visLbl.appendChild(el("span", null, "نمایش"));
        ctrls.appendChild(visLbl);

        var editBtn = el("button", "adm-btn adm-btn-sm adm-btn-primary", "ویرایش / عکس");
        editBtn.type = "button";
        editBtn.onclick = function () { openProductModal(it, merged); };
        ctrls.appendChild(editBtn);

        row.appendChild(ctrls);
        listWrap.appendChild(row);
      });
    }

    searchInp.addEventListener("input", function () {
      productFilters.search = searchInp.value;
      drawList();
    });
    catSel.addEventListener("change", function () {
      productFilters.category = catSel.value;
      drawList();
    });
    stSel.addEventListener("change", function () {
      productFilters.status = stSel.value;
      drawList();
    });

    drawList();
    root.appendChild(panel);
  }

  function updateItemField(it, patch, msg) {
    mutateAndSave(function (c) {
      if (it.isCustom) {
        c.customItems = (c.customItems || []).map(function (ci) {
          return ci.id === it.id ? Object.assign({}, ci, patch) : ci;
        });
      } else {
        c.itemOverrides = c.itemOverrides || {};
        c.itemOverrides[it.id] = Object.assign({}, c.itemOverrides[it.id] || {}, patch);
      }
    }, msg);
  }

  function openProductModal(existing, merged) {
    var curLabel = getCurrency(merged);
    var isEdit = Boolean(existing);
    var supportsVariants = Boolean(profile.capabilities && profile.capabilities.variants);
    var supportsEn = Boolean(profile.capabilities && profile.capabilities.enTitles);

    var state = {
      name: isEdit ? existing.name : "",
      enName: isEdit ? existing.enName || "" : "",
      categoryId: isEdit ? existing.categoryId : (merged.categories[0] ? merged.categories[0].id : ""),
      description: isEdit ? existing.description || "" : "",
      enDescription: isEdit ? existing.enDescription || "" : "",
      price: isEdit ? existing.price : 0,
      variants: isEdit && existing.variants && existing.variants.length
        ? existing.variants.map(function (v) { return Object.assign({}, v); })
        : [],
      hamiCode: isEdit ? existing.hamiCode || "" : "",
      image: isEdit ? existing.image || "../shared-images/espresso.jpg" : "../shared-images/espresso.jpg",
      available: isEdit ? existing.available : true,
      hidden: isEdit ? existing.hidden : false,
    };

    openModal(
      isEdit ? "ویرایش محصول: " + existing.name : "افزودن محصول جدید",
      function (body) {
        var grid = el("div", "adm-form-grid");

        var fName = el("div", "adm-field");
        fName.appendChild(el("label", "adm-label", "نام محصول *"));
        var inName = el("input", "adm-input");
        inName.value = state.name;
        fName.appendChild(inName);
        grid.appendChild(fName);

        var inEnName = null;
        if (supportsEn) {
          var fEn = el("div", "adm-field");
          fEn.appendChild(el("label", "adm-label", "نام انگلیسی (اختیاری)"));
          inEnName = el("input", "adm-input");
          inEnName.dir = "ltr";
          inEnName.value = state.enName;
          fEn.appendChild(inEnName);
          grid.appendChild(fEn);
        }

        var fCat = el("div", "adm-field");
        fCat.appendChild(el("label", "adm-label", "دسته‌بندی"));
        var selCat = el("select", "adm-select");
        merged.categories.forEach(function (c) {
          var op = el("option", null, c.name);
          op.value = c.id;
          selCat.appendChild(op);
        });
        selCat.value = state.categoryId;
        fCat.appendChild(selCat);
        grid.appendChild(fCat);

        var fHamiCode = el("div", "adm-field");
        fHamiCode.appendChild(el("label", "adm-label", "کد کالا / SKU در حامی (اختیاری)"));
        var inHamiCode = el("input", "adm-input");
        inHamiCode.dir = "ltr";
        inHamiCode.placeholder = "مثال: HAMI-101";
        inHamiCode.value = state.hamiCode || "";
        fHamiCode.appendChild(inHamiCode);
        grid.appendChild(fHamiCode);

        body.appendChild(grid);

        var fDesc = el("div", "adm-field");
        fDesc.appendChild(el("label", "adm-label", "توضیحات / ترکیبات"));
        var inDesc = el("textarea", "adm-textarea");
        inDesc.rows = 2;
        inDesc.value = state.description;
        fDesc.appendChild(inDesc);
        body.appendChild(fDesc);

        var inEnDesc = null;
        if (cafeId === "ansoo") {
          var fEnDesc = el("div", "adm-field");
          fEnDesc.appendChild(el("label", "adm-label", "توضیحات انگلیسی (برای en.html)"));
          inEnDesc = el("textarea", "adm-textarea");
          inEnDesc.rows = 2;
          inEnDesc.dir = "ltr";
          inEnDesc.value = state.enDescription;
          fEnDesc.appendChild(inEnDesc);
          body.appendChild(fEnDesc);
        }

        var priceSection = el("div", "adm-field");
        var useVariantsChk = null;
        var singlePriceWrap = el("div");
        var variantsWrap = el("div");

        if (supportsVariants) {
          var modeLbl = el("label", "adm-switch");
          modeLbl.style.marginBottom = "10px";
          useVariantsChk = el("input");
          useVariantsChk.type = "checkbox";
          useVariantsChk.checked = state.variants.length > 0;
          modeLbl.appendChild(useVariantsChk);
          modeLbl.appendChild(el("span", null, "محصول چندگزینه‌ای (دارای واریانت مثل 100% عربیکا / 70-30)"));
          priceSection.appendChild(modeLbl);
        }

        singlePriceWrap.appendChild(el("label", "adm-label", "قیمت (" + curLabel + ")"));
        var inPrice = el("input", "adm-input");
        inPrice.dir = "ltr";
        inPrice.value = String(state.price || 0);
        singlePriceWrap.appendChild(inPrice);
        priceSection.appendChild(singlePriceWrap);

        function redrawVariants() {
          clear(variantsWrap);
          variantsWrap.appendChild(el("label", "adm-label", "گزینه‌های قیمت (" + curLabel + ")"));
          if (!state.variants.length) {
            state.variants.push({ label: "100% عربیکا", price: state.price || 150000, icon: "☕" });
          }
          state.variants.forEach(function (v, idx) {
            var r = el("div", "adm-var-row");
            var lInp = el("input", "adm-input");
            lInp.placeholder = "عنوان گزینه";
            lInp.value = v.label || "";
            lInp.oninput = function () { v.label = lInp.value; };

            var pInp = el("input", "adm-input");
            pInp.dir = "ltr";
            pInp.style.maxWidth = "130px";
            pInp.placeholder = "قیمت";
            pInp.value = String(v.price || 0);
            pInp.oninput = function () { v.price = store.parsePrice(pInp.value); };

            var hInp = el("input", "adm-input");
            hInp.dir = "ltr";
            hInp.style.maxWidth = "110px";
            hInp.placeholder = "SKU حامی";
            hInp.value = String(v.hamiCode || "");
            hInp.oninput = function () { v.hamiCode = hInp.value.trim(); };

            var del = el("button", "adm-btn adm-btn-sm adm-btn-danger", "×");
            del.type = "button";
            del.onclick = function () {
              state.variants.splice(idx, 1);
              redrawVariants();
            };

            r.appendChild(lInp);
            r.appendChild(pInp);
            r.appendChild(hInp);
            if (state.variants.length > 1) r.appendChild(del);
            variantsWrap.appendChild(r);
          });
          var addV = el("button", "adm-btn adm-btn-sm", "+ افزودن گزینه جدید");
          addV.type = "button";
          addV.onclick = function () {
            state.variants.push({ label: "", price: state.price || 0, icon: "☕", hamiCode: "" });
            redrawVariants();
          };
          variantsWrap.appendChild(addV);
        }

        function syncPriceMode() {
          var isMulti = useVariantsChk && useVariantsChk.checked;
          singlePriceWrap.style.display = isMulti ? "none" : "block";
          variantsWrap.style.display = isMulti ? "block" : "none";
          if (isMulti) redrawVariants();
        }

        if (useVariantsChk) useVariantsChk.onchange = syncPriceMode;
        priceSection.appendChild(variantsWrap);
        syncPriceMode();
        body.appendChild(priceSection);

        body.appendChild(buildImagePickerSection(state, "تصویر محصول (آپلود یا انتخاب از گالری)"));

        var swRow = el("div", "adm-topbar-actions");
        var avL = el("label", "adm-switch adm-switch--stock");
        var avC = el("input");
        avC.type = "checkbox";
        avC.checked = state.available;
        avL.appendChild(avC);
        avL.appendChild(el("span", null, "محصول موجود است (در صورت خاموش بودن، مهر ناموجود روی کارت می‌خورد)"));

        var hiL = el("label", "adm-switch");
        var hiC = el("input");
        hiC.type = "checkbox";
        hiC.checked = !state.hidden;
        hiL.appendChild(hiC);
        hiL.appendChild(el("span", null, "نمایش در منو"));

        swRow.appendChild(avL);
        swRow.appendChild(hiL);
        body.appendChild(swRow);

        var errBox = el("div", "adm-error-box");
        errBox.style.marginTop = "12px";
        body.appendChild(errBox);

        body._collect = function () {
          errBox.style.display = "none";
          var cleanName = inName.value.trim();
          if (!cleanName) {
            errBox.textContent = "لطفاً نام محصول را وارد کنید.";
            errBox.style.display = "block";
            return null;
          }
          var isMulti = useVariantsChk && useVariantsChk.checked;
          var cleanVars = [];
          if (isMulti) {
            cleanVars = state.variants
              .filter(function (v) { return String(v.label || "").trim(); })
              .map(function (v) {
                return {
                  label: String(v.label).trim(),
                  price: store.parsePrice(v.price),
                  icon: v.icon || "☕",
                  hamiCode: String(v.hamiCode || "").trim(),
                };
              });
            if (!cleanVars.length) {
              errBox.textContent = "حداقل یک گزینه قیمت وارد کنید.";
              errBox.style.display = "block";
              return null;
            }
          }
          return {
            name: cleanName,
            enName: inEnName ? inEnName.value.trim() : "",
            categoryId: selCat.value,
            description: inDesc.value.trim(),
            enDescription: inEnDesc ? inEnDesc.value.trim() : "",
            price: isMulti ? cleanVars[0].price : store.parsePrice(inPrice.value),
            variants: isMulti ? cleanVars : [],
            hamiCode: inHamiCode ? inHamiCode.value.trim() : "",
            image: state.image.trim() || "../shared-images/espresso.jpg",
            available: avC.checked,
            hidden: !hiC.checked,
          };
        };
      },
      function (foot, close) {
        if (isEdit && existing.isCustom) {
          var delBtn = el("button", "adm-btn adm-btn-danger", "حذف محصول");
          delBtn.type = "button";
          delBtn.onclick = function () {
            mutateAndSave(function (c) {
              c.customItems = (c.customItems || []).filter(function (ci) { return ci.id !== existing.id; });
            }, "محصول حذف شد");
            close();
          };
          foot.appendChild(delBtn);
        } else if (isEdit && existing.isModified) {
          var rstItemBtn = el("button", "adm-btn", "بازگشت به حالت اصلی");
          rstItemBtn.type = "button";
          rstItemBtn.onclick = function () {
            mutateAndSave(function (c) {
              if (c.itemOverrides) delete c.itemOverrides[existing.id];
            }, "تغییرات «" + existing.name + "» به حالت اصلی برگشت");
            close();
          };
          foot.appendChild(rstItemBtn);
        }

        if (isEdit) {
          var dupBtn = el("button", "adm-btn", "کپی محصول");
          dupBtn.type = "button";
          dupBtn.onclick = function () {
            var data = document.getElementById("admModalBody")._collect();
            if (!data) return;
            data.name = data.name + " (جدید)";
            mutateAndSave(function (c) {
              c.customItems = c.customItems || [];
              c.customItems.unshift(Object.assign({ id: "custom_" + Date.now().toString(36) }, data));
            }, "محصول کپی و اضافه شد");
            close();
          };
          foot.appendChild(dupBtn);
        }

        var cancelBtn = el("button", "adm-btn", "انصراف");
        cancelBtn.type = "button";
        cancelBtn.onclick = close;
        var saveBtn = el("button", "adm-btn adm-btn-primary", isEdit ? "ذخیره تغییرات" : "افزودن به منو");
        saveBtn.type = "button";
        saveBtn.onclick = function () {
          var data = document.getElementById("admModalBody")._collect();
          if (!data) return;
          if (isEdit) {
            updateItemField(existing, data, "تغییرات «" + data.name + "» ذخیره شد");
          } else {
            mutateAndSave(function (c) {
              c.customItems = c.customItems || [];
              c.customItems.unshift(Object.assign({ id: "custom_" + Date.now().toString(36) }, data));
            }, "محصول جدید به منو اضافه شد");
          }
          close();
        };
        foot.appendChild(cancelBtn);
        foot.appendChild(saveBtn);
      }
    );
  }

  function openBulkPriceModal(merged) {
    var curLabel = getCurrency(merged);
    openModal(
      "تغییر گروهی قیمت‌ها",
      function (body) {
        var fScope = el("div", "adm-field");
        fScope.appendChild(el("label", "adm-label", "محدوده اعمال"));
        var selCat = el("select", "adm-select");
        selCat.appendChild(el("option", null, "همه محصولات منو")).value = "all";
        merged.categories.forEach(function (c) {
          var op = el("option", null, c.name);
          op.value = c.id;
          selCat.appendChild(op);
        });
        fScope.appendChild(selCat);
        body.appendChild(fScope);

        var fMode = el("div", "adm-field");
        fMode.appendChild(el("label", "adm-label", "نوع تغییر"));
        var selMode = el("select", "adm-select");
        [
          { v: "percent", l: "درصدی (مثلاً +10٪ یا -15٪)" },
          { v: "fixed", l: "مبلغ ثابت (" + curLabel + "، مثبت برای افزایش و منفی برای کاهش)" },
        ].forEach(function (m) {
          var op = el("option", null, m.l);
          op.value = m.v;
          selMode.appendChild(op);
        });
        fMode.appendChild(selMode);
        body.appendChild(fMode);

        var fVal = el("div", "adm-field");
        var lblVal = el("label", "adm-label", "مقدار تغییر");
        fVal.appendChild(lblVal);
        var inVal = el("input", "adm-input");
        inVal.dir = "ltr";
        inVal.type = "number";
        inVal.value = "10";
        fVal.appendChild(inVal);

        var chips = el("div", "adm-topbar-actions");
        chips.style.marginTop = "8px";
        function drawChips() {
          clear(chips);
          var list = selMode.value === "percent"
            ? ["-15", "-10", "+5", "+10", "+15", "+25"]
            : (curLabel === "ریال" ? ["-200000", "+100000", "+200000", "+500000"] : ["-20", "+10", "+20", "+50", "+10000", "+20000"]);
          list.forEach(function (p) {
            var b = el("button", "adm-btn adm-btn-sm", p + (selMode.value === "percent" ? "%" : ""));
            b.type = "button";
            b.onclick = function () { inVal.value = String(parseInt(p, 10)); };
            chips.appendChild(b);
          });
        }
        selMode.onchange = function () {
          inVal.value = selMode.value === "percent" ? "10" : String(getPriceStep());
          drawChips();
        };
        drawChips();
        fVal.appendChild(chips);
        body.appendChild(fVal);

        var fRound = el("div", "adm-field");
        fRound.appendChild(el("label", "adm-label", "رُند کردن قیمت جدید"));
        var selRound = el("select", "adm-select");
        [
          { v: "1", l: "بدون رُند کردن" },
          { v: "1000", l: "رُند به ۱,۰۰۰" },
          { v: "5000", l: "رُند به ۵,۰۰۰" },
          { v: "10000", l: "رُند به ۱۰,۰۰۰" },
        ].forEach(function (r) {
          var o = el("option", null, r.l);
          o.value = r.v;
          selRound.appendChild(o);
        });
        selRound.value = (cafeId === "august" || cafeId === "naya") ? "1" : (curLabel === "ریال" ? "10000" : "1000");
        fRound.appendChild(selRound);
        body.appendChild(fRound);

        body._apply = function () {
          var amount = parseFloat(inVal.value);
          var mode = selMode.value;
          var step = parseInt(selRound.value, 10) || 1;
          var scope = selCat.value;
          if (!isFinite(amount) || amount === 0) return false;

          function calc(p) {
            if (!p || p <= 0) return p;
            var raw = mode === "percent" ? p * (1 + amount / 100) : p + amount;
            if (step > 1) raw = Math.round(raw / step) * step;
            return Math.max(0, Math.round(raw));
          }

          mutateAndSave(function (c) {
            c.itemOverrides = c.itemOverrides || {};
            merged.items.forEach(function (it) {
              if (scope !== "all" && it.categoryId !== scope) return;
              var newPrice = calc(it.price);
              var newVars = it.variants && it.variants.length
                ? it.variants.map(function (v) { return Object.assign({}, v, { price: calc(v.price) }); })
                : [];
              if (it.isCustom) {
                c.customItems = (c.customItems || []).map(function (ci) {
                  if (ci.id !== it.id) return ci;
                  return Object.assign({}, ci, { price: newVars.length ? newVars[0].price : newPrice, variants: newVars });
                });
              } else {
                var ov = c.itemOverrides[it.id] || {};
                ov.price = newVars.length ? newVars[0].price : newPrice;
                if (newVars.length) ov.variants = newVars;
                c.itemOverrides[it.id] = ov;
              }
            });
          }, "قیمت محصولات انتخاب‌شده به‌روزرسانی شد");
          return true;
        };
      },
      function (foot, close) {
        var cBtn = el("button", "adm-btn", "انصراف");
        cBtn.type = "button";
        cBtn.onclick = close;
        var okBtn = el("button", "adm-btn adm-btn-primary", "اعمال تغییر گروهی");
        okBtn.type = "button";
        okBtn.onclick = function () {
          if (document.getElementById("admModalBody")._apply()) close();
        };
        foot.appendChild(cBtn);
        foot.appendChild(okBtn);
      }
    );
  }

  /* ========= Categories Management ========= */

  function renderCategories(root, merged) {
    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "مدیریت دسته‌بندی‌ها (" + merged.categories.length + ")"));

    var addCatBtn = el("button", "adm-btn adm-btn-sm adm-btn-primary", "+ افزودن دسته‌بندی جدید");
    addCatBtn.type = "button";
    addCatBtn.onclick = function () {
      var catState = { image: "../shared-images/latte.jpg" };
      openModal(
        "افزودن دسته‌بندی جدید",
        function (body) {
          var f1 = el("div", "adm-field");
          f1.appendChild(el("label", "adm-label", "نام دسته‌بندی *"));
          var inNm = el("input", "adm-input");
          f1.appendChild(inNm);
          body.appendChild(f1);

          var f2 = el("div", "adm-field");
          f2.appendChild(el("label", "adm-label", "زیرعنوان / نام انگلیسی (اختیاری)"));
          var inSub = el("input", "adm-input");
          inSub.dir = "ltr";
          f2.appendChild(inSub);
          body.appendChild(f2);

          body.appendChild(buildImagePickerSection(catState, "تصویر دسته‌بندی"));

          body._collect = function () {
            var nm = inNm.value.trim();
            if (!nm) return null;
            return {
              id: "cat_" + Date.now().toString(36),
              name: nm,
              enName: inSub.value.trim(),
              subtitle: inSub.value.trim(),
              icon: "✨",
              image: catState.image || "../shared-images/latte.jpg",
            };
          };
        },
        function (foot, close) {
          var cb = el("button", "adm-btn", "انصراف");
          cb.type = "button";
          cb.onclick = close;
          var sb = el("button", "adm-btn adm-btn-primary", "ایجاد دسته‌بندی");
          sb.type = "button";
          sb.onclick = function () {
            var res = document.getElementById("admModalBody")._collect();
            if (!res) return;
            mutateAndSave(function (c) {
              c.customCategories = c.customCategories || [];
              c.customCategories.push(res);
            }, "دسته‌بندی «" + res.name + "» اضافه شد");
            close();
          };
          foot.appendChild(cb);
          foot.appendChild(sb);
        }
      );
    };
    head.appendChild(addCatBtn);
    panel.appendChild(head);

    var list = el("div", "adm-prod-list");
    merged.categories.forEach(function (cat) {
      var cnt = merged.items.filter(function (it) { return it.categoryId === cat.id && !it.hidden; }).length;
      var row = el("div", "adm-prod-row" + (cat.hidden ? " is-hidden-item" : ""));
      var left = el("div", "adm-prod-main");
      if (cat.image) {
        var cThumb = el("img", "adm-prod-thumb");
        cThumb.src = toPreviewImgSrc(cat.image);
        cThumb.alt = cat.name;
        left.appendChild(cThumb);
      }
      var info = el("div");
      info.appendChild(el("div", "adm-prod-name", (cat.icon ? cat.icon + " " : "") + cat.name));
      info.appendChild(el("div", "adm-prod-meta", cnt + " محصول فعال" + (cat.isCustom ? " • دسته جدید" : "")));
      left.appendChild(info);
      row.appendChild(left);

      var ctrls = el("div", "adm-prod-ctrls");
      var nmInp = el("input", "adm-input");
      nmInp.style.width = "165px";
      nmInp.style.padding = "6px 10px";
      nmInp.value = cat.name;
      var saveNm = el("button", "adm-btn adm-btn-sm", "تغییر نام");
      saveNm.type = "button";
      saveNm.onclick = function () {
        var nv = nmInp.value.trim();
        if (!nv) return;
        mutateAndSave(function (c) {
          c.categoryOverrides = c.categoryOverrides || {};
          c.categoryOverrides[cat.id] = Object.assign({}, c.categoryOverrides[cat.id] || {}, { name: nv });
        }, "نام دسته‌بندی ذخیره شد");
      };

      var editCatBtn = el("button", "adm-btn adm-btn-sm", "تصویر / جزئیات");
      editCatBtn.type = "button";
      editCatBtn.onclick = function () {
        var cState = { image: cat.image || "../shared-images/latte.jpg" };
        openModal(
          "ویرایش دسته‌بندی: " + cat.name,
          function (body) {
            var fN = el("div", "adm-field");
            fN.appendChild(el("label", "adm-label", "نام دسته‌بندی"));
            var iN = el("input", "adm-input");
            iN.value = cat.name;
            fN.appendChild(iN);
            body.appendChild(fN);

            var fS = el("div", "adm-field");
            fS.appendChild(el("label", "adm-label", "زیرعنوان / نام انگلیسی"));
            var iS = el("input", "adm-input");
            iS.dir = "ltr";
            iS.value = cat.subtitle || cat.enName || "";
            fS.appendChild(iS);
            body.appendChild(fS);

            body.appendChild(buildImagePickerSection(cState, "تصویر دسته‌بندی"));
            body._collect = function () {
              return {
                name: iN.value.trim() || cat.name,
                subtitle: iS.value.trim(),
                enName: iS.value.trim(),
                image: cState.image,
              };
            };
          },
          function (foot, close) {
            var cb = el("button", "adm-btn", "انصراف");
            cb.onclick = close;
            var sb = el("button", "adm-btn adm-btn-primary", "ذخیره");
            sb.onclick = function () {
              var patch = document.getElementById("admModalBody")._collect();
              mutateAndSave(function (c) {
                c.categoryOverrides = c.categoryOverrides || {};
                c.categoryOverrides[cat.id] = Object.assign({}, c.categoryOverrides[cat.id] || {}, patch);
              }, "دسته‌بندی به‌روزرسانی شد");
              close();
            };
            foot.appendChild(cb);
            foot.appendChild(sb);
          }
        );
      };

      var visLbl = el("label", "adm-switch");
      var visChk = el("input");
      visChk.type = "checkbox";
      visChk.checked = !cat.hidden;
      visChk.onchange = function () {
        mutateAndSave(function (c) {
          c.categoryOverrides = c.categoryOverrides || {};
          c.categoryOverrides[cat.id] = Object.assign({}, c.categoryOverrides[cat.id] || {}, { hidden: !visChk.checked });
        }, visChk.checked ? "دسته‌بندی نمایش داده می‌شود" : "دسته‌بندی مخفی شد");
      };
      visLbl.appendChild(visChk);
      visLbl.appendChild(el("span", null, "نمایش"));

      ctrls.appendChild(nmInp);
      ctrls.appendChild(saveNm);
      ctrls.appendChild(editCatBtn);
      ctrls.appendChild(visLbl);

      if (cat.isCustom) {
        var delBtn = el("button", "adm-btn adm-btn-sm adm-btn-danger", "حذف");
        delBtn.type = "button";
        delBtn.onclick = function () {
          mutateAndSave(function (c) {
            c.customCategories = (c.customCategories || []).filter(function (x) { return x.id !== cat.id; });
          }, "دسته‌بندی حذف شد");
        };
        ctrls.appendChild(delBtn);
      }

      row.appendChild(ctrls);
      list.appendChild(row);
    });
    panel.appendChild(list);
    root.appendChild(panel);
  }

  /* ========= Info & Site Content ========= */

  function renderInfo(root, merged) {
    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "ویرایش اطلاعات و محتوای " + (merged.info.name || profile.siteTitle)));
    panel.appendChild(head);

    var form = el("form");
    var inputs = {};
    var grid = el("div", "adm-form-grid");

    var fields = (profile.infoFields || []).slice();
    if (!fields.some(function (f) { return f.key === "currency"; })) {
      fields.push({ key: "currency", label: "واحد پول نمایشی (مثلاً تومان یا ریال)", type: "text" });
    }
    if (!fields.some(function (f) { return f.key === "bannerText"; })) {
      fields.push({ key: "bannerText", label: "متن بنر اطلاعیه بالای سایت (اختیاری)", type: "text" });
      fields.push({ key: "showBanner", label: "نمایش بنر اطلاعیه بالای سایت", type: "toggle" });
    }

    fields.forEach(function (fd) {
      var wrap = el("div", "adm-field");
      if (fd.type === "toggle") {
        var lbl = el("label", "adm-switch");
        var chk = el("input");
        chk.type = "checkbox";
        chk.checked = merged.info[fd.key] !== false;
        lbl.appendChild(chk);
        lbl.appendChild(el("span", null, fd.label));
        wrap.appendChild(lbl);
        inputs[fd.key] = { type: "toggle", el: chk };
      } else {
        wrap.appendChild(el("label", "adm-label", fd.label));
        var inp = fd.type === "textarea" ? el("textarea", "adm-textarea") : el("input", "adm-input");
        if (fd.type === "textarea") inp.rows = 3;
        if (fd.dir) inp.dir = fd.dir;
        inp.placeholder = fd.placeholder || "";
        inp.value = merged.info[fd.key] !== undefined ? String(merged.info[fd.key]) : "";
        wrap.appendChild(inp);
        inputs[fd.key] = { type: fd.type, el: inp };
      }
      grid.appendChild(wrap);
    });

    form.appendChild(grid);

    var logoImageVal = merged.info.logoImage || "";
    if (cafeId === "brioche" || cafeId === "template") {
      var logoField = el("div", "adm-field");
      logoField.appendChild(el("label", "adm-label", "تصویر لوگوی دلخواه (اختیاری — جایگزین مونوگرام متنی)"));
      var lRow = el("div", "adm-topbar-actions");
      var lPrev = el("img", "adm-prod-thumb");
      lPrev.style.display = logoImageVal ? "block" : "none";
      if (logoImageVal) lPrev.src = toPreviewImgSrc(logoImageVal);
      var lInp = el("input");
      lInp.type = "file";
      lInp.accept = "image/*";
      lInp.style.display = "none";
      var lUpBtn = el("button", "adm-btn adm-btn-sm", "آپلود لوگوی جدید");
      lUpBtn.type = "button";
      lUpBtn.onclick = function () { lInp.click(); };
      var lRemBtn = el("button", "adm-btn adm-btn-sm adm-btn-danger", "حذف لوگو");
      lRemBtn.type = "button";
      lRemBtn.style.display = logoImageVal ? "inline-flex" : "none";
      lRemBtn.onclick = function () {
        logoImageVal = "";
        lPrev.style.display = "none";
        lRemBtn.style.display = "none";
      };
      lInp.onchange = function () {
        var f = lInp.files && lInp.files[0];
        if (!f) return;
        var rd = new FileReader();
        rd.onload = function (ev) {
          var im = new Image();
          im.onload = function () {
            var maxW = 240;
            var sc = im.width > maxW ? maxW / im.width : 1;
            var cv = document.createElement("canvas");
            cv.width = Math.max(1, Math.round(im.width * sc));
            cv.height = Math.max(1, Math.round(im.height * sc));
            cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height);
            logoImageVal = cv.toDataURL("image/png");
            lPrev.src = logoImageVal;
            lPrev.style.display = "block";
            lRemBtn.style.display = "inline-flex";
          };
          im.src = ev.target.result;
        };
        rd.readAsDataURL(f);
      };
      lRow.appendChild(lPrev);
      lRow.appendChild(lUpBtn);
      lRow.appendChild(lRemBtn);
      lRow.appendChild(lInp);
      logoField.appendChild(lRow);
      form.appendChild(logoField);
    }

    var saveBtn = el("button", "adm-btn adm-btn-primary", "ذخیره و اعمال روی سایت");
    saveBtn.type = "submit";
    form.appendChild(saveBtn);

    form.onsubmit = function (e) {
      e.preventDefault();
      mutateAndSave(function (c) {
        c.info = c.info || {};
        Object.keys(inputs).forEach(function (k) {
          var item = inputs[k];
          c.info[k] = item.type === "toggle" ? item.el.checked : item.el.value.trim();
        });
        if (cafeId === "brioche" || cafeId === "template") {
          c.info.logoImage = logoImageVal;
        }
      }, "اطلاعات سایت با موفقیت ذخیره و اعمال شد");
    };

    panel.appendChild(form);
    root.appendChild(panel);
  }

  /* ========= Appearance & Square Stamp ========= */

  function renderAppearance(root) {
    var def = profile.defaultTheme || {};
    var ap = cfg.appearance || {};
    var curAccent = ap.accent || def.accent || "#f59e0b";
    var curBg = ap.background || "";
    var curSurface = ap.surface || "";
    var curStampText = ap.stampText || "ناموجود";
    var curStampEnText = ap.stampEnText || "OUT OF STOCK";

    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "تنظیم رنگ‌بندی، تم و مهر ناموجود"));
    panel.appendChild(head);

    panel.appendChild(el("label", "adm-label", "پالت‌های آماده"));
    var presetsWrap = el("div", "adm-presets-grid");
    [
      { label: "پیش‌فرض سایت", accent: def.accent, bg: "" },
      { label: "کهربایی کلاسیک", accent: "#d97706", bg: "" },
      { label: "سبز جنگلی", accent: "#1e3a34", bg: "" },
      { label: "زرشکی مدرن", accent: "#9f1239", bg: "" },
      { label: "کاراملی دنج", accent: "#b56a3b", bg: "" },
      { label: "سرمه‌ای لوکس", accent: "#1d4ed8", bg: "" },
    ].forEach(function (pr) {
      var b = el("button", "adm-preset-btn");
      b.type = "button";
      var dot = el("span", "adm-color-dot");
      dot.style.background = pr.accent;
      b.appendChild(dot);
      b.appendChild(el("span", null, pr.label));
      b.onclick = function () {
        mutateAndSave(function (c) {
          c.appearance = Object.assign({}, c.appearance || {}, { accent: pr.accent, background: pr.bg });
        }, "رنگ‌بندی «" + pr.label + "» اعمال شد");
      };
      presetsWrap.appendChild(b);
    });
    panel.appendChild(presetsWrap);

    var grid = el("div", "adm-form-grid");
    var fAcc = el("div", "adm-field");
    fAcc.appendChild(el("label", "adm-label", "رنگ اصلی (دکمه‌ها و تأکیدها)"));
    var accInp = el("input", "adm-input");
    accInp.type = "color";
    accInp.style.height = "44px";
    accInp.value = /^#[0-9a-f]{6}$/i.test(curAccent) ? curAccent : "#f59e0b";
    fAcc.appendChild(accInp);
    grid.appendChild(fAcc);

    var fBg = el("div", "adm-field");
    fBg.appendChild(el("label", "adm-label", "رنگ پس‌زمینه دلخواه (اختیاری، مثلاً #0f141c یا خالی)"));
    var bgInp = el("input", "adm-input");
    bgInp.dir = "ltr";
    bgInp.placeholder = "خالی = پیش‌فرض سایت";
    bgInp.value = curBg;
    fBg.appendChild(bgInp);
    grid.appendChild(fBg);

    var fSurf = el("div", "adm-field");
    fSurf.appendChild(el("label", "adm-label", "رنگ کارت‌ها / سطوح دلخواه (اختیاری)"));
    var surfInp = el("input", "adm-input");
    surfInp.dir = "ltr";
    surfInp.placeholder = "خالی = پیش‌فرض سایت";
    surfInp.value = curSurface;
    fSurf.appendChild(surfInp);
    grid.appendChild(fSurf);

    var selMode = null;
    if (profile.capabilities && profile.capabilities.themeModeToggle) {
      var fMode = el("div", "adm-field");
      fMode.appendChild(el("label", "adm-label", "حالت پیش‌فرض منو (روشن / تاریک)"));
      selMode = el("select", "adm-select");
      [
        { v: "light", l: "تم روشن پیش‌فرض" },
        { v: "dark", l: "تم تاریک پیش‌فرض" },
      ].forEach(function (m) {
        var op = el("option", null, m.l);
        op.value = m.v;
        selMode.appendChild(op);
      });
      selMode.value = ap.defaultThemeMode || "light";
      fMode.appendChild(selMode);
      grid.appendChild(fMode);
    }

    var fStamp = el("div", "adm-field");
    fStamp.appendChild(el("label", "adm-label", "متن مهر مربعی ناموجود"));
    var stampInp = el("input", "adm-input");
    stampInp.value = curStampText;
    fStamp.appendChild(stampInp);
    grid.appendChild(fStamp);

    var stampEnInp = null;
    if (profile.capabilities && profile.capabilities.bilingual) {
      var fStampEn = el("div", "adm-field");
      fStampEn.appendChild(el("label", "adm-label", "متن مهر در نسخه انگلیسی (en.html)"));
      stampEnInp = el("input", "adm-input");
      stampEnInp.dir = "ltr";
      stampEnInp.value = curStampEnText;
      fStampEn.appendChild(stampEnInp);
      grid.appendChild(fStampEn);
    }
    panel.appendChild(grid);

    // Live Square Stamp Preview
    var prevWrap = el("div", "adm-field");
    prevWrap.appendChild(el("label", "adm-label", "پیش‌نمایش مهر مربعی کوبیده‌شده روی محصولات ناموجود"));
    var prevCard = el("div", "adm-stamp-preview-card");
    var prevBox = el("div", "adm-stamp-preview-box");
    var prevMain = el("span", null, curStampText);
    prevMain.style.fontSize = "17px";
    prevMain.style.fontWeight = "900";
    var prevSub = el("span", null, "تمام شد");
    prevSub.style.fontSize = "10px";
    prevSub.style.opacity = "0.85";
    prevBox.appendChild(prevMain);
    prevBox.appendChild(prevSub);
    prevCard.appendChild(prevBox);
    prevWrap.appendChild(prevCard);
    panel.appendChild(prevWrap);

    stampInp.oninput = function () {
      prevMain.textContent = stampInp.value.trim() || "ناموجود";
    };

    var acts = el("div", "adm-topbar-actions");
    var saveBtn = el("button", "adm-btn adm-btn-primary", "ذخیره تنظیمات ظاهر و مهر");
    saveBtn.type = "button";
    saveBtn.onclick = function () {
      if (cafeId === "template" && selMode) {
        try { localStorage.setItem("cafe_menu_theme", selMode.value); } catch (e) {}
      }
      mutateAndSave(function (c) {
        c.appearance = Object.assign({}, c.appearance || {}, {
          accent: accInp.value,
          background: bgInp.value.trim(),
          surface: surfInp.value.trim(),
          stampText: stampInp.value.trim() || "ناموجود",
          stampEnText: stampEnInp ? (stampEnInp.value.trim() || "OUT OF STOCK") : undefined,
          defaultThemeMode: selMode ? selMode.value : undefined,
        });
      }, "تنظیمات ظاهر ذخیره شد");
    };
    var resetColorBtn = el("button", "adm-btn", "بازگشت به ظاهر پیش‌فرض");
    resetColorBtn.type = "button";
    resetColorBtn.onclick = function () {
      mutateAndSave(function (c) {
        c.appearance = {};
      }, "ظاهر سایت به حالت پیش‌فرض بازگشت");
    };
    acts.appendChild(saveBtn);
    acts.appendChild(resetColorBtn);

    if (profile.capabilities && profile.capabilities.bilingual && profile.enMenuUrl) {
      var enL = el("a", "adm-btn", "پیش‌نمایش منوی انگلیسی ↗");
      enL.href = profile.enMenuUrl;
      enL.target = "_blank";
      acts.appendChild(enL);
    }

    panel.appendChild(acts);
    root.appendChild(panel);
  }

  /* ========= Surveys & Accounts ========= */

  function renderSurveys(root) {
    var key = profile.capabilities && profile.capabilities.surveysKey;
    var list = [];
    try {
      list = JSON.parse(localStorage.getItem(key) || "[]");
      if (!Array.isArray(list)) list = [];
    } catch (e) {
      list = [];
    }

    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "نتایج نظرسنجی مشتریان (" + list.length + ")"));
    if (list.length) {
      var clr = el("button", "adm-btn adm-btn-sm adm-btn-danger", "پاک کردن همه نظرات");
      clr.onclick = function () {
        localStorage.removeItem(key);
        showToast("نظرات پاک شدند");
        renderMain();
      };
      head.appendChild(clr);
    }
    panel.appendChild(head);

    if (!list.length) {
      panel.appendChild(el("div", "adm-empty", "هنوز بازخوردی توسط مشتریان در صفحه درباره کافه ثبت نشده است."));
    } else {
      var avgQ = (list.reduce(function (s, x) { return s + ((x.ratings && x.ratings.quality) || 0); }, 0) / list.length).toFixed(1);
      var avgS = (list.reduce(function (s, x) { return s + ((x.ratings && x.ratings.staff) || 0); }, 0) / list.length).toFixed(1);
      var avgA = (list.reduce(function (s, x) { return s + ((x.ratings && x.ratings.ambiance) || 0); }, 0) / list.length).toFixed(1);

      var stats = el("div", "adm-kpi-grid");
      [
        { l: "میانگین کیفیت سفارش", v: avgQ + " از 5" },
        { l: "میانگین برخورد پرسنل", v: avgS + " از 5" },
        { l: "میانگین فضای کافه", v: avgA + " از 5" },
      ].forEach(function (st) {
        var kc = el("div", "adm-kpi-card");
        kc.appendChild(el("div", "adm-kpi-label", st.l));
        kc.appendChild(el("div", "adm-kpi-value", st.v));
        stats.appendChild(kc);
      });
      panel.appendChild(stats);

      var cards = el("div", "adm-prod-list");
      list.forEach(function (item, idx) {
        var r = el("div", "adm-prod-row");
        var inf = el("div");
        var rts = item.ratings || {};
        inf.appendChild(el("div", "adm-prod-name", "کیفیت: " + (rts.quality || "-") + "★  |  پرسنل: " + (rts.staff || "-") + "★  |  محیط: " + (rts.ambiance || "-") + "★"));
        inf.appendChild(el("div", "adm-prod-meta", item.comment || "بدون دیدگاه متنی"));
        r.appendChild(inf);
        var del = el("button", "adm-btn adm-btn-sm adm-btn-danger", "حذف");
        del.onclick = function () {
          list.splice(idx, 1);
          localStorage.setItem(key, JSON.stringify(list));
          renderMain();
        };
        r.appendChild(del);
        cards.appendChild(r);
      });
      panel.appendChild(cards);
    }
    root.appendChild(panel);
  }

  function renderAccounts(root) {
    var key = profile.capabilities && profile.capabilities.accountKey;
    var acc = null;
    try {
      acc = JSON.parse(localStorage.getItem(key) || "null");
    } catch (e) {
      acc = null;
    }

    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "پروفایل کاربری ذخیره‌شده در این مرورگر"));
    panel.appendChild(head);

    if (!acc || !acc.name) {
      panel.appendChild(el("div", "adm-empty", "در حال حاضر کاربری از بخش «حساب کاربری» منو وارد نشده است."));
    } else {
      var row = el("div", "adm-prod-row");
      var left = el("div");
      left.appendChild(el("div", "adm-prod-name", acc.name));
      left.appendChild(el("div", "adm-prod-meta", "شماره تماس: " + (acc.phone || "-")));
      row.appendChild(left);
      var out = el("button", "adm-btn adm-btn-sm adm-btn-danger", "خروج / حذف حساب");
      out.onclick = function () {
        localStorage.removeItem(key);
        showToast("اطلاعات کاربر پاک شد");
        renderMain();
      };
      row.appendChild(out);
      panel.appendChild(row);
    }
    root.appendChild(panel);
  }

  /* ========= Security, PIN Change & Backup ========= */

  function renderSettings(root, merged) {
    var secMeta = store.getSecurityMeta(cafeId);

    var pinPanel = el("div", "adm-panel");
    var pHead = el("div", "adm-panel-head");
    pHead.appendChild(el("h3", "adm-panel-title", "امنیت و تغییر پین ورود باریستا (PBKDF2-SHA256)"));
    pHead.appendChild(el("span", "adm-badge " + (secMeta.isDefault ? "adm-badge--danger" : "adm-badge--ready"), secMeta.isDefault ? "پین پیش‌فرض ناامن" : "پین اختصاصی فعال"));
    pinPanel.appendChild(pHead);

    var pForm = el("form");
    pForm.noValidate = true;

    var pGrid = el("div", "adm-form-grid");
    var fCur = el("div", "adm-field");
    fCur.appendChild(el("label", "adm-label", "پین فعلی *"));
    var inCur = el("input", "adm-input");
    inCur.type = "password";
    inCur.inputMode = "numeric";
    inCur.dir = "ltr";
    inCur.placeholder = "****";
    fCur.appendChild(inCur);

    var fNew = el("div", "adm-field");
    fNew.appendChild(el("label", "adm-label", "پین جدید (۴ تا ۸ رقم عددی) *"));
    var inNew = el("input", "adm-input");
    inNew.type = "password";
    inNew.inputMode = "numeric";
    inNew.dir = "ltr";
    inNew.placeholder = "مثلاً 4829";
    fNew.appendChild(inNew);

    var fConf = el("div", "adm-field");
    fConf.appendChild(el("label", "adm-label", "تکرار پین جدید *"));
    var inConf = el("input", "adm-input");
    inConf.type = "password";
    inConf.inputMode = "numeric";
    inConf.dir = "ltr";
    inConf.placeholder = "تکرار پین جدید";
    fConf.appendChild(inConf);

    [fCur, fNew, fConf].forEach(function (x) { pGrid.appendChild(x); });
    pForm.appendChild(pGrid);

    var pinErr = el("div", "adm-error-box");
    pForm.appendChild(pinErr);

    var savePinBtn = el("button", "adm-btn adm-btn-primary", "ثبت پین جدید امنیتی");
    savePinBtn.type = "submit";
    pForm.appendChild(savePinBtn);

    pForm.onsubmit = function (e) {
      e.preventDefault();
      pinErr.style.display = "none";
      var curVal = store.normalizeDigits(inCur.value).trim();
      var newVal = store.normalizeDigits(inNew.value).trim();
      var confVal = store.normalizeDigits(inConf.value).trim();

      if (!curVal) {
        pinErr.textContent = "لطفاً پین فعلی را وارد کنید.";
        pinErr.style.display = "block";
        return;
      }
      if (newVal !== confVal) {
        pinErr.textContent = "پین جدید با تکرار آن مطابقت ندارد.";
        pinErr.style.display = "block";
        return;
      }

      savePinBtn.disabled = true;
      store.changePin(cafeId, curVal, newVal).then(function (res) {
        savePinBtn.disabled = false;
        if (!res || !res.ok) {
          pinErr.textContent = (res && res.error) || "خطا در تغییر پین.";
          pinErr.style.display = "block";
          return;
        }
        inCur.value = "";
        inNew.value = "";
        inConf.value = "";
        showToast("پین ورود با موفقیت تغییر کرد و نشست‌های قبلی باطل شدند");
        renderMain();
      });
    };
    pinPanel.appendChild(pForm);

    // Auto-lock selector
    var alWrap = el("div", "adm-field");
    alWrap.style.marginTop = "16px";
    alWrap.style.maxWidth = "340px";
    alWrap.appendChild(el("label", "adm-label", "قفل خودکار پنل هنگام عدم فعالیت"));
    var alSel = el("select", "adm-select");
    [
      { v: "15", l: "بعد از ۱۵ دقیقه عدم فعالیت" },
      { v: "30", l: "بعد از ۳۰ دقیقه عدم فعالیت" },
      { v: "60", l: "بعد از ۱ ساعت عدم فعالیت" },
      { v: "480", l: "بعد از ۸ ساعت (پایان شیفت)" },
      { v: "0", l: "غیرفعال (فقط قفل دستی)" },
    ].forEach(function (opt) {
      var o = el("option", null, opt.l);
      o.value = opt.v;
      alSel.appendChild(o);
    });
    alSel.value = String(secMeta.autoLockMinutes !== undefined ? secMeta.autoLockMinutes : 60);
    alSel.onchange = function () {
      store.setAutoLockMinutes(cafeId, parseInt(alSel.value, 10)).then(function () {
        showToast("تنظیم قفل خودکار ذخیره شد");
        renderMain();
      });
    };
    alWrap.appendChild(alSel);
    pinPanel.appendChild(alWrap);
    root.appendChild(pinPanel);

    // Security Audit Log
    var logPanel = el("div", "adm-panel");
    var lHead = el("div", "adm-panel-head");
    lHead.appendChild(el("h3", "adm-panel-title", "گزارش رویدادهای امنیتی"));
    logPanel.appendChild(lHead);
    if (!secMeta.auditLog || !secMeta.auditLog.length) {
      logPanel.appendChild(el("div", "adm-prod-meta", "هنوز رویداد امنیتی ثبت نشده است."));
    } else {
      var logList = el("div", "adm-prod-list");
      secMeta.auditLog.slice(0, 10).forEach(function (ev) {
        var r = el("div", "adm-prod-row");
        r.style.padding = "8px 12px";
        r.appendChild(el("div", null, ev.detail || ev.type));
        r.appendChild(el("span", "adm-prod-meta", formatFaDateTime(ev.ts)));
        logList.appendChild(r);
      });
      logPanel.appendChild(logList);
    }
    root.appendChild(logPanel);

    // Backup & Restore
    var bkPanel = el("div", "adm-panel");
    var bHead = el("div", "adm-panel-head");
    bHead.appendChild(el("h3", "adm-panel-title", "پشتیبان‌گیری، خروجی و بازنشانی منو"));
    bkPanel.appendChild(bHead);

    var acts = el("div", "adm-topbar-actions");
    var expBtn = el("button", "adm-btn", "دانلود بکاپ منو + آرشیو فروش (JSON)");
    expBtn.type = "button";
    expBtn.onclick = function () {
      downloadFile(cafeId + "-full-backup.json", store.exportJson(cafeId, true), "application/json;charset=utf-8");
      showToast("فایل بکاپ کامل دانلود شد (بدون پین)");
    };

    var impInp = el("input");
    impInp.type = "file";
    impInp.accept = ".json,application/json";
    impInp.style.display = "none";
    var impBtn = el("button", "adm-btn", "بازیابی از فایل JSON");
    impBtn.type = "button";
    impBtn.onclick = function () { impInp.click(); };
    impInp.onchange = function () {
      var f = impInp.files && impInp.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function (ev) {
        if (store.importJson(cafeId, ev.target.result)) {
          refreshCachedLedger();
          showToast("تنظیمات و آرشیو با موفقیت بازیابی شد");
          renderMain();
        } else {
          showToast("فایل بکاپ معتبر نیست");
        }
      };
      rd.readAsText(f);
    };

    acts.appendChild(expBtn);
    acts.appendChild(impBtn);
    acts.appendChild(impInp);

    if (profile.capabilities && profile.capabilities.exportDataJs) {
      var djsBtn = el("button", "adm-btn adm-btn-primary", "دانلود فایل data.js به‌روزشده");
      djsBtn.type = "button";
      djsBtn.onclick = function () {
        var exportData = {
          cafe: merged.info,
          categories: [{ id: "all", title: "تمامی محصولات", subtitle: "ALL ITEMS", icon: "✨" }].concat(
            merged.categories
              .filter(function (c) { return !c.hidden; })
              .map(function (c) { return { id: c.id, title: c.name, subtitle: c.subtitle || "", icon: c.icon || "☕" }; })
          ),
          products: merged.items
            .filter(function (it) { return !it.hidden; })
            .map(function (it, idx) {
              var out = {
                id: idx + 1,
                category: it.categoryId,
                title: it.name,
                enTitle: it.enName || "",
                description: it.description || "",
                image: it.image || "",
                available: it.available !== false,
              };
              if (it.variants && it.variants.length) {
                out.variants = it.variants;
              } else {
                out.price = it.price;
              }
              return out;
            }),
        };
        downloadFile("data.js", store.exportTemplateDataJs(exportData), "application/javascript;charset=utf-8");
        showToast("فایل data.js جدید دانلود شد");
      };
      acts.appendChild(djsBtn);
    }

    var rstBtn = el("button", "adm-btn adm-btn-danger", "بازنشانی تنظیمات منو به حالت اولیه");
    rstBtn.type = "button";
    rstBtn.onclick = function () {
      openModal(
        "تأیید امنیتی بازنشانی منو",
        function (body) {
          body.appendChild(el("p", null, "تمام تغییرات محصولات، قیمت‌ها، رنگ و اطلاعات این کافه به حالت پیش‌فرض برمی‌گردد (آرشیو فروش روزانه حفظ می‌شود). برای تأیید، پین مدیریت را وارد کنید:"));
          var pIn = el("input", "adm-input");
          pIn.type = "password";
          pIn.inputMode = "numeric";
          pIn.dir = "ltr";
          pIn.placeholder = "پین فعلی";
          body.appendChild(pIn);
          var errB = el("div", "adm-error-box");
          errB.style.marginTop = "10px";
          body.appendChild(errB);
          body._verifyInput = pIn;
          body._errBox = errB;
        },
        function (foot, close) {
          var c = el("button", "adm-btn", "انصراف");
          c.onclick = close;
          var y = el("button", "adm-btn adm-btn-danger", "تأیید و بازنشانی منو");
          y.onclick = function () {
            var mBody = document.getElementById("admModalBody");
            var pinVal = mBody._verifyInput.value;
            mBody._errBox.style.display = "none";
            store.verifyPinOnly(cafeId, pinVal).then(function (res) {
              if (!res || !res.ok) {
                mBody._errBox.textContent = (res && res.error) || "پین نادرست است.";
                mBody._errBox.style.display = "block";
                return;
              }
              store.reset(cafeId);
              close();
              showToast("تنظیمات منو به حالت پیش‌فرض بازگشت");
              renderMain();
            });
          };
          foot.appendChild(c);
          foot.appendChild(y);
        }
      );
    };
    acts.appendChild(rstBtn);

    bkPanel.appendChild(acts);
    root.appendChild(bkPanel);
  }

  /* ========= Hami POS Integration Tab ========= */

  function syncJobPillClass(status) {
    if (status === "done") return "adm-hami-pill adm-hami-pill--confirmed";
    if (status === "failed") return "adm-hami-pill adm-hami-pill--failed";
    if (status === "pending" || status === "retrying") return "adm-hami-pill adm-hami-pill--pending";
    return "adm-hami-pill";
  }

  function renderHami(root, merged) {
    var curLabel = getCurrency(merged);
    if (!store.isServerMode || !store.isServerMode()) {
      var offBanner = el("div", "adm-info-banner adm-info-banner--warn");
      offBanner.innerHTML =
        "<div><strong>حالت آفلاین مرورگر (<bdi dir='ltr'>file://</bdi>):</strong> برای اتصال مستقیم و دوطرفه به نرم‌افزار حامی، صف ارسال و شبیه‌ساز حامی، لازم است سرور پایتون را اجرا کرده و پنل را از طریق <bdi dir='ltr'>http://127.0.0.1:8080</bdi> باز کنید.</div>" +
        "<div style='margin-top:6px;font-size:0.8rem'>اجرا در ویندوز: فایل <code>start-server.bat</code> یا دستور <code dir='ltr'>python -m uvicorn server.app:app --host 127.0.0.1 --port 8080</code></div>";
      root.appendChild(offBanner);
      return;
    }

    if (!hamiState.loaded && !hamiState.loading) {
      refreshHamiData(true);
    }

    var s = hamiState.settings;
    var st = hamiState.stats || {};

    if (!s) {
      var loadP = el("div", "adm-panel");
      loadP.appendChild(el("div", "adm-empty", hamiState.error ? ("خطا: " + hamiState.error) : "در حال دریافت تنظیمات و وضعیت اتصال حامی..."));
      if (hamiState.error) {
        var retryLoad = el("button", "adm-btn adm-btn-sm adm-btn-primary", "تلاش مجدد");
        retryLoad.type = "button";
        retryLoad.onclick = function () { refreshHamiData(true); };
        loadP.appendChild(retryLoad);
      }
      root.appendChild(loadP);
      return;
    }

    var modeText = s.mode === "live"
      ? "اتصال مستقیم به سرور حامی مشتری (Live)"
      : (s.mode === "mock" ? "حالت شبیه‌ساز حامی (Mock POS)" : "اتصال حامی غیرفعال");
    var bannerCls = "adm-info-banner " + (s.mode === "disabled" ? "adm-info-banner--warn" : (s.lastTestOk === false ? "adm-info-banner--warn" : (s.mode === "live" ? "adm-info-banner--ok" : "adm-info-banner--info")));
    var banner = el("div", bannerCls);
    var bInfo = el("div");
    bInfo.appendChild(el("strong", null, "وضعیت حامی: " + modeText));
    if (s.lastTestMessage) {
      bInfo.appendChild(el("div", "adm-prod-meta", "آخرین تست اتصال: " + s.lastTestMessage + (s.lastTestAt ? " • " + formatFaTime(s.lastTestAt) : "")));
    }
    if (s.lastSyncAt) {
      bInfo.appendChild(el("div", "adm-prod-meta", "آخرین همگام‌سازی موفق: " + formatFaTime(s.lastSyncAt)));
    }
    if (hamiState.error) {
      bInfo.appendChild(el("div", "adm-prod-meta", "خطا: " + hamiState.error));
    }
    banner.appendChild(bInfo);
    if (s.mode === "mock") {
      var simLink = el("a", "adm-btn adm-btn-sm adm-btn-primary", "🖥️ باز کردن شبیه‌ساز حامی ↗");
      simLink.href = getSimulatorUrl();
      simLink.target = "_blank";
      banner.appendChild(simLink);
    }
    root.appendChild(banner);

    // KPI Cards
    var kpiGrid = el("div", "adm-kpi-grid");
    var kpiMode = s.mode === "live" ? "Live API" : (s.mode === "mock" ? "Mock POS" : "غیرفعال");
    var kpiConnSub = "واحد حامی: " + (s.hamiCurrency === "toman" ? "تومان" : "ریال") + " • ضریب سایت: ×" + String(s.siteToRialMultiplier || 10);
    [
      {
        label: "وضعیت اتصال حامی",
        val: kpiMode,
        sub: kpiConnSub,
      },
      {
        label: "فاکتورهای فروش حامی",
        val: "در انتظار: " + (st.ordersPendingHami || 0),
        sub: "تایید: " + (st.ordersConfirmedHami || 0) + " • رد: " + (st.ordersRejectedHami || 0),
      },
      {
        label: "صف ارسال و خطا",
        val: String((st.queuePending || 0) + (st.queueFailed || 0)),
        sub: "در صف: " + (st.queuePending || 0) + " • ناموفق: " + (st.queueFailed || 0),
      },
      {
        label: "کدهای نگاشت‌شده (SKU)",
        val: String((hamiState.mappings || []).length),
        sub: "کل آیتم منو: " + merged.items.length + " محصول • " + merged.categories.length + " دسته",
      },
    ].forEach(function (k) {
      var kc = el("div", "adm-kpi-card");
      kc.appendChild(el("div", "adm-kpi-label", k.label));
      kc.appendChild(el("div", "adm-kpi-value", k.val));
      kc.appendChild(el("div", "adm-kpi-sub", k.sub));
      kpiGrid.appendChild(kc);
    });
    root.appendChild(kpiGrid);

    // Quick Actions Bar
    var actionPanel = el("div", "adm-panel");
    var actHead = el("div", "adm-panel-head");
    actHead.style.marginBottom = "0";
    actHead.appendChild(el("h3", "adm-panel-title", "عملیات سریع همگام‌سازی با حامی"));
    var actBar = el("div", "adm-topbar-actions");

    var btnTest = el("button", "adm-btn adm-btn-sm adm-btn-primary", "🔌 تست اتصال حامی");
    btnTest.type = "button";
    btnTest.onclick = function () {
      btnTest.disabled = true;
      store.hami
        .testConnection(cafeId)
        .then(function (res) {
          btnTest.disabled = false;
          showToast(res && res.ok ? ("✓ اتصال برقرار است: " + (res.message || "OK")) : ("✕ خطای اتصال: " + ((res && (res.message || res.error)) || "نامشخص")));
          refreshHamiData(true);
        })
        .catch(function (err) {
          btnTest.disabled = false;
          showToast("خطای تست اتصال: " + ((err && err.message) || "نامشخص"));
        });
    };

    var btnPush = el("button", "adm-btn adm-btn-sm", "⬆️ ارسال کل منو به حامی (Push All)");
    btnPush.type = "button";
    btnPush.onclick = function () {
      btnPush.disabled = true;
      store.hami
        .pushCatalog(cafeId)
        .then(function (res) {
          btnPush.disabled = false;
          if (res && res.ok !== false) {
            showToast("⬆️ ارسال به حامی انجام شد (" + (res.categoriesSynced || 0) + " دسته، " + (res.productsSynced || 0) + " کالا)");
          } else {
            showToast("خطا در ارسال منو: " + ((res && res.error) || (res && res.failed ? res.failed + " خطا" : "نامشخص")));
          }
          refreshHamiData(true);
        })
        .catch(function (err) {
          btnPush.disabled = false;
          showToast("خطا در Push: " + ((err && err.message) || "نامشخص"));
        });
    };

    var btnPull = el("button", "adm-btn adm-btn-sm", "⬇️ دریافت منو و قیمت از حامی (Pull)");
    btnPull.type = "button";
    btnPull.onclick = function () {
      btnPull.disabled = true;
      store.hami
        .pullCatalog(cafeId)
        .then(function (res) {
          return store.syncConfigFromServer(cafeId).then(function () {
            cfg = store.load(cafeId);
            btnPull.disabled = false;
            if (res && res.ok !== false) {
              showToast("⬇️ منو از حامی همگام شد (" + (res.productsUpdated || 0) + " تغییر)");
            } else {
              showToast("خطا در دریافت منو: " + ((res && res.error) || "نامشخص"));
            }
            refreshHamiData(true);
          });
        })
        .catch(function (err) {
          btnPull.disabled = false;
          showToast("خطا در Pull منو: " + ((err && err.message) || "نامشخص"));
        });
    };

    var btnPullInv = el("button", "adm-btn adm-btn-sm", "🧾 استعلام فاکتورها از حامی");
    btnPullInv.type = "button";
    btnPullInv.onclick = function () {
      btnPullInv.disabled = true;
      store.hami
        .pullInvoices(cafeId)
        .then(function (res) {
          return (bus ? bus.syncOrdersFromServer(cafeId, "admin") : Promise.resolve()).then(function () {
            btnPullInv.disabled = false;
            if (res && res.ok !== false) {
              showToast("🧾 استعلام فاکتورها انجام شد (" + (res.updated || 0) + " بروزرسانی)");
            } else {
              showToast("خطا در استعلام فاکتور: " + ((res && res.error) || "نامشخص"));
            }
            refreshHamiData(true);
          });
        })
        .catch(function (err) {
          btnPullInv.disabled = false;
          showToast("خطا در استعلام فاکتور: " + ((err && err.message) || "نامشخص"));
        });
    };

    var btnSim = el("a", "adm-btn adm-btn-sm adm-btn-amber", "🖥️ شبیه‌ساز POS حامی ↗");
    btnSim.href = getSimulatorUrl();
    btnSim.target = "_blank";

    [btnTest, btnPush, btnPull, btnPullInv, btnSim].forEach(function (b) { actBar.appendChild(b); });
    actHead.appendChild(actBar);
    actionPanel.appendChild(actHead);
    root.appendChild(actionPanel);

    // Sub-tabs Navigation
    var subTabs = el("div", "adm-hami-subtabs");
    [
      { id: "config", label: "⚙️ تنظیمات اتصال و مالی" },
      { id: "mappings", label: "🔗 نگاشت کد کالاها (SKU)" },
      { id: "queue", label: "📤 صف ارسال (" + hamiState.queue.length + ")" },
      { id: "logs", label: "📜 لاگ API حامی (" + hamiState.logs.length + ")" },
    ].forEach(function (stItem) {
      var b = el("button", "adm-hami-subtab" + (hamiState.subTab === stItem.id ? " is-active" : ""), stItem.label);
      b.type = "button";
      b.onclick = function () {
        hamiState.subTab = stItem.id;
        renderMain();
      };
      subTabs.appendChild(b);
    });
    root.appendChild(subTabs);

    if (hamiState.subTab === "config") {
      renderHamiConfigSubTab(root, s, curLabel);
    } else if (hamiState.subTab === "mappings") {
      renderHamiMappingsSubTab(root, merged, curLabel);
    } else if (hamiState.subTab === "queue") {
      renderHamiQueueSubTab(root);
    } else {
      renderHamiLogsSubTab(root);
    }
  }

  function renderHamiConfigSubTab(root, s, curLabel) {
    var connPanel = el("div", "adm-panel");
    connPanel.appendChild(el("div", "adm-panel-head", null)).appendChild(el("h3", "adm-panel-title", "تنظیمات اتصال به وب‌سرویس حامی (API)"));

    var grid = el("div", "adm-form-grid");

    function mkField(label, inputEl) {
      var w = el("div", "adm-field");
      w.appendChild(el("label", "adm-label", label));
      w.appendChild(inputEl);
      grid.appendChild(w);
      return inputEl;
    }

    var selMode = el("select", "adm-select");
    [
      { v: "mock", l: "شبیه‌ساز حامی (Mock POS)" },
      { v: "live", l: "اتصال مستقیم به سرور حامی مشتری (Live)" },
      { v: "disabled", l: "غیرفعال (بدون ارسال به حامی)" },
    ].forEach(function (o) {
      var op = el("option", null, o.l);
      op.value = o.v;
      selMode.appendChild(op);
    });
    selMode.value = s.mode || "mock";
    mkField("حالت اتصال حامی", selMode);

    var inBaseUrl = el("input", "adm-input");
    inBaseUrl.dir = "ltr";
    inBaseUrl.placeholder = "https://pos.example-cafe.ir:8443";
    inBaseUrl.value = s.baseUrl || "";
    mkField("آدرس سرور حامی (Base URL)", inBaseUrl);

    var selAuth = el("select", "adm-select");
    [
      { v: "bearer", l: "Bearer Token (Authorization: Bearer)" },
      { v: "api_key_header", l: "API Key Header (سفارشی)" },
      { v: "basic", l: "HTTP Basic Auth (Username/Password)" },
      { v: "token_exchange", l: "Token Exchange (دریافت توکن با نام کاربری)" },
      { v: "custom_headers", l: "هدرهای سفارشی (Custom Headers JSON)" },
    ].forEach(function (o) {
      var op = el("option", null, o.l);
      op.value = o.v;
      selAuth.appendChild(op);
    });
    selAuth.value = s.authType || "bearer";
    mkField("نوع احراز هویت حامی", selAuth);

    var selPayload = el("select", "adm-select");
    [
      { v: "standard_camel", l: "Standard JSON (camelCase)" },
      { v: "hami_pascal", l: "Hami .NET / SQL Style (PascalCase)" },
      { v: "custom_map", l: "نگاشت سفارشی کلیدها (Custom Field Map)" },
    ].forEach(function (o) {
      var op = el("option", null, o.l);
      op.value = o.v;
      selPayload.appendChild(op);
    });
    selPayload.value = s.payloadStyle || "standard_camel";
    mkField("قالب JSON ارسالی به حامی", selPayload);

    var inApiKey = el("input", "adm-input");
    inApiKey.type = "password";
    inApiKey.dir = "ltr";
    inApiKey.autocomplete = "new-password";
    inApiKey.placeholder = s.hasApiKey ? ("ثبت شده (" + (s.apiKey || "****") + ") — برای حفظ خالی بگذارید") : "کلید API یا توکن حامی";
    mkField("API Key / Token (برای عدم تغییر خالی بگذارید)", inApiKey);

    var inKeyHeader = el("input", "adm-input");
    inKeyHeader.dir = "ltr";
    inKeyHeader.value = s.apiKeyHeader || "X-Api-Key";
    mkField("نام هدر API Key", inKeyHeader);

    var inUser = el("input", "adm-input");
    inUser.dir = "ltr";
    inUser.value = s.username || "";
    mkField("نام کاربری وب‌سرویس حامی", inUser);

    var inPass = el("input", "adm-input");
    inPass.type = "password";
    inPass.dir = "ltr";
    inPass.autocomplete = "new-password";
    inPass.placeholder = s.hasPassword ? ("ثبت شده (" + (s.password || "****") + ") — برای حفظ خالی بگذارید") : "رمز عبور وب‌سرویس";
    mkField("رمز عبور حامی", inPass);

    var inBranch = el("input", "adm-input");
    inBranch.dir = "ltr";
    inBranch.value = s.branchId || "1";
    mkField("کد شعبه در حامی (Branch ID)", inBranch);

    var inTerm = el("input", "adm-input");
    inTerm.dir = "ltr";
    inTerm.value = s.terminalId || "1";
    mkField("کد صندوق / ترمینال (Terminal ID)", inTerm);

    var selHamiCur = el("select", "adm-select");
    [
      { v: "rial", l: "ریال (پیش‌فرض حامی)" },
      { v: "toman", l: "تومان" },
    ].forEach(function (o) {
      var op = el("option", null, o.l);
      op.value = o.v;
      selHamiCur.appendChild(op);
    });
    selHamiCur.value = s.hamiCurrency || "rial";
    mkField("واحد پول در سیستم حامی", selHamiCur);

    var inTimeout = el("input", "adm-input");
    inTimeout.type = "number";
    inTimeout.min = "2";
    inTimeout.max = "60";
    inTimeout.dir = "ltr";
    inTimeout.value = String(s.timeoutSeconds || 12);
    mkField("مهلت انتظار درخواست (ثانیه)", inTimeout);

    connPanel.appendChild(grid);

    var sslWrap = el("div");
    sslWrap.style.marginTop = "10px";
    var sslLbl = el("label", "adm-switch");
    var chkSsl = el("input");
    chkSsl.type = "checkbox";
    chkSsl.checked = s.verifySsl !== false;
    sslLbl.appendChild(chkSsl);
    sslLbl.appendChild(el("span", null, "بررسی اعتبار گواهی SSL سرور حامی (در سرورهای داخلی خودامضا می‌توانید خاموش کنید)"));
    sslWrap.appendChild(sslLbl);
    connPanel.appendChild(sslWrap);

    // Webhook Configuration
    var whField = el("div", "adm-field");
    whField.style.marginTop = "14px";
    whField.appendChild(el("label", "adm-label", "آدرس وب‌هوک برگشتی حامی (Webhook URL — برای آپدیت لحظه‌ای تایید/رد فاکتور، قیمت و موجودی از سمت حامی)"));
    var whRow = el("div", "adm-webhook-row");
    var whUrl = (global.location && global.location.origin ? global.location.origin : "http://127.0.0.1:8080") + (store.getApiBase() || "") + "/api/sites/" + encodeURIComponent(cafeId) + "/hami/webhook";
    var inWhUrl = el("input", "adm-input");
    inWhUrl.readOnly = true;
    inWhUrl.value = whUrl;
    var copyWhBtn = el("button", "adm-btn adm-btn-sm", "کپی آدرس وب‌هوک");
    copyWhBtn.type = "button";
    copyWhBtn.onclick = function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(whUrl).then(function () { showToast("آدرس وب‌هوک کپی شد"); });
      } else {
        inWhUrl.select();
        try { document.execCommand("copy"); showToast("آدرس وب‌هوک کپی شد"); } catch (e) {}
      }
    };
    whRow.appendChild(inWhUrl);
    whRow.appendChild(copyWhBtn);
    whField.appendChild(whRow);
    connPanel.appendChild(whField);

    var fWhSec = el("div", "adm-field");
    fWhSec.appendChild(el("label", "adm-label", "کلید محرمانه وب‌هوک (Webhook Secret / هدر X-Hami-Secret)"));
    var inWhSecret = el("input", "adm-input");
    inWhSecret.type = "password";
    inWhSecret.dir = "ltr";
    inWhSecret.autocomplete = "new-password";
    inWhSecret.placeholder = s.hasWebhookSecret ? ("ثبت شده (" + (s.webhookSecret || "****") + ") — برای حفظ خالی بگذارید") : "کلید امضای وب‌هوک";
    fWhSec.appendChild(inWhSecret);
    connPanel.appendChild(fWhSec);

    root.appendChild(connPanel);

    // Sync Policies & Financials Panel
    var polPanel = el("div", "adm-panel");
    polPanel.appendChild(el("div", "adm-panel-head", null)).appendChild(el("h3", "adm-panel-title", "موارد همگام‌سازی خودکار، مالیات و هزینه‌های فاکتور"));

    var toggleDefs = [
      { key: "syncProducts", label: "همگام‌سازی کالاها (ایجاد/ویرایش/مخفی)" },
      { key: "syncPrices", label: "همگام‌سازی لحظه‌ای تغییر قیمت‌ها" },
      { key: "syncAvailability", label: "همگام‌سازی موجودی / ناموجود شدن" },
      { key: "syncCategories", label: "همگام‌سازی دسته‌بندی‌ها (گروه‌کالا)" },
      { key: "syncInvoices", label: "ثبت خودکار فاکتور هنگام سفارش مشتری/باریستا" },
      { key: "syncCustomers", label: "ثبت اطلاعات و موبایل مشتری در باشگاه حامی" },
      { key: "autoConfirmOnPreparing", label: "تایید خودکار فاکتور حامی هنگام «شروع آماده‌سازی»" },
      { key: "autoRejectOnCancel", label: "رد خودکار فاکتور حامی هنگام «لغو سفارش»" },
      { key: "printInKitchen", label: "ارسال دستور چاپ فیش آشپزخانه به حامی (PrintInKitchen)" },
      { key: "addNewProductsOnPull", label: "افزودن خودکار کالاهای جدید حامی به منو هنگام Pull" },
      { key: "requirePhoneForDelivery", label: "الزامی بودن شماره تماس در سفارش «ارسال با پیک»" },
    ];
    var switchGrid = el("div", "adm-switch-grid");
    var switchEls = {};
    toggleDefs.forEach(function (td) {
      var lbl = el("label", "adm-switch");
      var chk = el("input");
      chk.type = "checkbox";
      chk.checked = Boolean(s[td.key]);
      lbl.appendChild(chk);
      lbl.appendChild(el("span", null, td.label));
      switchGrid.appendChild(lbl);
      switchEls[td.key] = chk;
    });
    polPanel.appendChild(switchGrid);

    var finGrid = el("div", "adm-form-grid");
    finGrid.style.marginTop = "14px";
    function mkFin(lblText, val) {
      var w = el("div", "adm-field");
      w.appendChild(el("label", "adm-label", lblText));
      var inp = el("input", "adm-input");
      inp.dir = "ltr";
      inp.value = String(val !== undefined && val !== null ? val : 0);
      w.appendChild(inp);
      finGrid.appendChild(w);
      return inp;
    }
    var inTax = mkFin("مالیات بر ارزش افزوده (%)", s.taxRatePercent || 0);
    var inSvc = mkFin("حق سرویس سالن (%)", s.serviceChargePercent || 0);
    var inPkg = mkFin("هزینه بسته‌بندی بیرون‌بر/پیک (" + curLabel + ")", s.packagingFee || 0);
    var inDel = mkFin("هزینه ارسال پیک (" + curLabel + ")", s.deliveryFee || 0);
    var inPullInt = mkFin("بازه استعلام خودکار از حامی (ثانیه، 0 = فقط دستی/وب‌هوک)", s.pullIntervalSec || 0);
    polPanel.appendChild(finGrid);

    // Advanced JSON Details
    var advDet = el("details", "adm-details");
    advDet.appendChild(el("summary", null, "⚙️ تنظیمات پیشرفته آدرس Endpointها، هدرهای دلخواه و نگاشت فیلدهای JSON (کلیک کنید)"));
    var advBody = el("div", "adm-details-body");

    var fEp = el("div", "adm-field");
    fEp.appendChild(el("label", "adm-label", "Endpoint Map (JSON)"));
    var txtEp = el("textarea", "adm-textarea adm-code-pre");
    txtEp.dir = "ltr";
    txtEp.rows = 8;
    txtEp.value = JSON.stringify(s.endpoints || {}, null, 2);
    fEp.appendChild(txtEp);
    advBody.appendChild(fEp);

    var fCh = el("div", "adm-field");
    fCh.appendChild(el("label", "adm-label", "Custom Headers (JSON)"));
    var txtCh = el("textarea", "adm-textarea adm-code-pre");
    txtCh.dir = "ltr";
    txtCh.rows = 3;
    txtCh.value = JSON.stringify(s.customHeaders || {}, null, 2);
    fCh.appendChild(txtCh);
    advBody.appendChild(fCh);

    var fFm = el("div", "adm-field");
    fFm.appendChild(el("label", "adm-label", "Custom Field Map (JSON — برای حالت custom_map)"));
    var txtFm = el("textarea", "adm-textarea adm-code-pre");
    txtFm.dir = "ltr";
    txtFm.rows = 4;
    txtFm.value = JSON.stringify(s.customFieldMap || {}, null, 2);
    fFm.appendChild(txtFm);
    advBody.appendChild(fFm);

    advDet.appendChild(advBody);
    polPanel.appendChild(advDet);

    var errBox = el("div", "adm-error-box");
    errBox.style.marginTop = "12px";
    polPanel.appendChild(errBox);

    var saveWrap = el("div", "adm-topbar-actions");
    saveWrap.style.marginTop = "14px";
    var saveBtn = el("button", "adm-btn adm-btn-primary", "💾 ذخیره تنظیمات اتصال حامی");
    saveBtn.type = "button";
    saveBtn.onclick = function () {
      errBox.style.display = "none";
      var parsedEp, parsedCh, parsedFm;
      try {
        parsedEp = JSON.parse(txtEp.value || "{}");
        parsedCh = JSON.parse(txtCh.value || "{}");
        parsedFm = JSON.parse(txtFm.value || "{}");
      } catch (e) {
        errBox.textContent = "ساختار JSON در تنظیمات پیشرفته نامعتبر است: " + e.message;
        errBox.style.display = "block";
        return;
      }
      var patch = {
        mode: selMode.value,
        baseUrl: inBaseUrl.value.trim(),
        authType: selAuth.value,
        payloadStyle: selPayload.value,
        apiKeyHeader: inKeyHeader.value.trim() || "X-Api-Key",
        username: inUser.value.trim(),
        branchId: inBranch.value.trim() || "1",
        terminalId: inTerm.value.trim() || "1",
        hamiCurrency: selHamiCur.value,
        verifySsl: chkSsl.checked,
        timeoutSeconds: Math.max(2, parseInt(store.normalizeDigits(inTimeout.value), 10) || 12),
        taxRatePercent: parseFloat(store.normalizeDigits(inTax.value)) || 0,
        serviceChargePercent: parseFloat(store.normalizeDigits(inSvc.value)) || 0,
        packagingFee: store.parsePrice(inPkg.value),
        deliveryFee: store.parsePrice(inDel.value),
        pullIntervalSec: Math.max(0, parseInt(store.normalizeDigits(inPullInt.value), 10) || 0),
        endpoints: parsedEp,
        customHeaders: parsedCh,
        customFieldMap: parsedFm,
      };
      if (inApiKey.value.trim()) patch.apiKey = inApiKey.value.trim();
      if (inPass.value.trim()) patch.password = inPass.value.trim();
      if (inWhSecret.value.trim()) patch.webhookSecret = inWhSecret.value.trim();
      toggleDefs.forEach(function (td) {
        patch[td.key] = Boolean(switchEls[td.key].checked);
      });

      saveBtn.disabled = true;
      store.hami
        .saveSettings(cafeId, patch)
        .then(function (res) {
          saveBtn.disabled = false;
          if (res && res.settings) hamiState.settings = res.settings;
          showToast("✓ تنظیمات اتصال حامی با موفقیت ذخیره شد");
          refreshHamiData(true);
        })
        .catch(function (err) {
          saveBtn.disabled = false;
          errBox.textContent = (err && err.message) || "خطا در ذخیره تنظیمات حامی";
          errBox.style.display = "block";
        });
    };
    saveWrap.appendChild(saveBtn);
    polPanel.appendChild(saveWrap);
    root.appendChild(polPanel);
  }

  function renderHamiMappingsSubTab(root, merged, curLabel) {
    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "جدول نگاشت کد کالاها و دسته‌بندی‌ها با حامی (SKU / PLU)"));
    var acts = el("div", "adm-topbar-actions");

    var mapIndex = {};
    (hamiState.mappings || []).forEach(function (m) {
      var k = m.entityType + "|" + m.localId + "|" + (m.variantKey || "");
      mapIndex[k] = Object.assign({}, m);
    });

    var rowsData = [];
    merged.categories.forEach(function (c) {
      var k = "category|" + c.id + "|";
      var cur = mapIndex[k] || { entityType: "category", localId: c.id, variantKey: "", hamiId: "", hamiCode: c.id, meta: { name: c.name } };
      rowsData.push({ kindLabel: "دسته‌بندی", name: c.name, priceText: "—", rec: cur });
    });
    merged.items.forEach(function (it) {
      if (it.variants && it.variants.length) {
        it.variants.forEach(function (v, vi) {
          var vk = "v" + vi;
          var k = "product|" + it.id + "|" + vk;
          var cur = mapIndex[k] || {
            entityType: "product",
            localId: it.id,
            variantKey: vk,
            hamiId: "",
            hamiCode: v.hamiCode || "",
            meta: { name: it.name + " (" + v.label + ")" },
          };
          rowsData.push({
            kindLabel: "گزینه محصول",
            name: it.name + " (" + v.label + ")",
            priceText: store.formatPrice(v.price) + " " + curLabel,
            rec: cur,
          });
        });
      } else {
        var k = "product|" + it.id + "|";
        var cur = mapIndex[k] || {
          entityType: "product",
          localId: it.id,
          variantKey: "",
          hamiId: "",
          hamiCode: it.hamiCode || "",
          meta: { name: it.name },
        };
        rowsData.push({
          kindLabel: "محصول",
          name: it.name,
          priceText: store.formatPrice(it.price) + " " + curLabel,
          rec: cur,
        });
      }
    });

    var btnAuto = el("button", "adm-btn adm-btn-sm", "✨ تطبیق خودکار کد و نام با حامی");
    btnAuto.type = "button";
    btnAuto.onclick = function () {
      btnAuto.disabled = true;
      store.hami
        .autoMatchMappings(cafeId)
        .then(function (res) {
          btnAuto.disabled = false;
          if (res && Array.isArray(res.mappings)) hamiState.mappings = res.mappings;
          showToast("✨ تطبیق خودکار با کالاهای حامی انجام شد (" + (hamiState.mappings.length || 0) + " نگاشت)");
          renderMain();
        })
        .catch(function (err) {
          btnAuto.disabled = false;
          showToast("خطا در تطبیق خودکار: " + ((err && err.message) || "نامشخص"));
        });
    };

    var btnSaveMap = el("button", "adm-btn adm-btn-sm adm-btn-primary", "💾 ذخیره همه نگاشت‌ها");
    btnSaveMap.type = "button";
    btnSaveMap.onclick = function () {
      btnSaveMap.disabled = true;
      var payload = rowsData.map(function (r) { return r.rec; });
      store.hami
        .saveMappings(cafeId, payload)
        .then(function (res) {
          btnSaveMap.disabled = false;
          if (res && Array.isArray(res.mappings)) hamiState.mappings = res.mappings;
          showToast("✓ نگاشت کدهای کالا در حامی ذخیره شد");
          renderMain();
        })
        .catch(function (err) {
          btnSaveMap.disabled = false;
          showToast("خطا در ذخیره نگاشت: " + ((err && err.message) || "نامشخص"));
        });
    };

    acts.appendChild(btnAuto);
    acts.appendChild(btnSaveMap);
    head.appendChild(acts);
    panel.appendChild(head);

    var sInp = el("input", "adm-input");
    sInp.type = "search";
    sInp.placeholder = "جستجو بر اساس نام کالا یا کد حامی...";
    sInp.value = hamiState.mappingSearch || "";
    sInp.style.marginBottom = "12px";
    panel.appendChild(sInp);

    var tblWrap = el("div", "adm-table-wrap");
    var tbl = el("table", "adm-table");
    var thead = el("thead");
    var hr = el("tr");
    ["نوع", "نام در منو / واریانت", "شناسه محلی", "قیمت منو", "Hami ID در سیستم حامی", "کد کالا / SKU در حامی"].forEach(function (h) {
      hr.appendChild(el("th", null, h));
    });
    thead.appendChild(hr);
    tbl.appendChild(thead);
    var tbody = el("tbody");
    tbl.appendChild(tbody);
    tblWrap.appendChild(tbl);
    panel.appendChild(tblWrap);

    function drawMappingRows() {
      clear(tbody);
      var q = normFa(hamiState.mappingSearch || "");
      var filtered = rowsData.filter(function (row) {
        if (!q) return true;
        return normFa(row.name + " " + row.rec.localId + " " + row.rec.hamiCode + " " + row.rec.hamiId).indexOf(q) !== -1;
      });
      filtered.slice(0, 220).forEach(function (row) {
        var tr = el("tr");
        tr.appendChild(el("td", null, row.kindLabel));
        tr.appendChild(el("td", null, row.name));
        var tdId = el("td");
        var bId = el("bdi", null, row.rec.localId + (row.rec.variantKey ? ":" + row.rec.variantKey : ""));
        bId.dir = "ltr";
        tdId.appendChild(bId);
        tr.appendChild(tdId);
        tr.appendChild(el("td", null, row.priceText));

        var tdHId = el("td");
        var inpHId = el("input", "adm-input");
        inpHId.dir = "ltr";
        inpHId.style.minWidth = "110px";
        inpHId.value = row.rec.hamiId || "";
        inpHId.placeholder = "ID حامی";
        inpHId.oninput = function () { row.rec.hamiId = inpHId.value.trim(); };
        tdHId.appendChild(inpHId);
        tr.appendChild(tdHId);

        var tdHCode = el("td");
        var inpHCode = el("input", "adm-input");
        inpHCode.dir = "ltr";
        inpHCode.style.minWidth = "120px";
        inpHCode.value = row.rec.hamiCode || "";
        inpHCode.placeholder = "SKU / PLU";
        inpHCode.oninput = function () { row.rec.hamiCode = inpHCode.value.trim(); };
        tdHCode.appendChild(inpHCode);
        tr.appendChild(tdHCode);

        tbody.appendChild(tr);
      });
      if (!filtered.length) {
        var emptyTr = el("tr");
        var emptyTd = el("td", null, "موردی مطابق جستجو یافت نشد.");
        emptyTd.colSpan = 6;
        emptyTr.appendChild(emptyTd);
        tbody.appendChild(emptyTr);
      }
    }

    sInp.oninput = function () {
      hamiState.mappingSearch = sInp.value;
      drawMappingRows();
    };
    drawMappingRows();
    root.appendChild(panel);
  }

  function renderHamiQueueSubTab(root) {
    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "صف ارسال و تلاش مجدد خودکار (Outbox Retry Queue)"));
    var acts = el("div", "adm-topbar-actions");

    var btnRef = el("button", "adm-btn adm-btn-sm", "بروزرسانی صف");
    btnRef.type = "button";
    btnRef.onclick = function () { refreshHamiData(true); };

    var btnRetryAll = el("button", "adm-btn adm-btn-sm adm-btn-primary", "🔄 تلاش مجدد صف‌های ناموفق/در انتظار");
    btnRetryAll.type = "button";
    btnRetryAll.onclick = function () {
      btnRetryAll.disabled = true;
      store.hami
        .retryQueue(cafeId)
        .then(function () {
          btnRetryAll.disabled = false;
          showToast("🔄 پردازش مجدد صف انجام شد");
          refreshHamiData(true);
        })
        .catch(function () {
          btnRetryAll.disabled = false;
          showToast("خطا در اجرای مجدد صف");
        });
    };

    acts.appendChild(btnRef);
    acts.appendChild(btnRetryAll);
    head.appendChild(acts);
    panel.appendChild(head);

    if (!hamiState.queue.length) {
      panel.appendChild(el("div", "adm-empty", "صف ارسال خالی است و مورد معلقی وجود ندارد."));
      root.appendChild(panel);
      return;
    }

    var tblWrap = el("div", "adm-table-wrap");
    var tbl = el("table", "adm-table");
    var thead = el("thead");
    var hr = el("tr");
    ["شناسه", "عملیات / موجودیت", "وضعیت", "تلاش", "کد HTTP / خطا", "زمان", "اقدام"].forEach(function (h) {
      hr.appendChild(el("th", null, h));
    });
    thead.appendChild(hr);
    tbl.appendChild(thead);

    var tbody = el("tbody");
    hamiState.queue.forEach(function (job) {
      var tr = el("tr");
      tr.appendChild(el("td", null, "#" + job.id));
      tr.appendChild(el("td", null, job.action + " (" + job.entityType + ":" + job.entityId + ")"));

      var tdSt = el("td");
      tdSt.appendChild(el("span", syncJobPillClass(job.status), job.status));
      tr.appendChild(tdSt);

      tr.appendChild(el("td", null, job.attempts + "/" + job.maxAttempts));
      tr.appendChild(el("td", null, (job.lastHttpStatus ? "HTTP " + job.lastHttpStatus + " " : "") + (job.lastError || "—")));
      tr.appendChild(el("td", null, formatFaTime(job.updatedAt || job.createdAt)));

      var tdAct = el("td");
      var jActs = el("div", "adm-topbar-actions");
      var btnJRetry = el("button", "adm-btn adm-btn-sm", "↻ تلاش");
      btnJRetry.type = "button";
      btnJRetry.onclick = function () {
        store.hami.retryQueue(cafeId, job.id).then(function () {
          showToast("تلاش مجدد کار #" + job.id + " اجرا شد");
          refreshHamiData(true);
        });
      };
      var btnJDel = el("button", "adm-btn adm-btn-sm adm-btn-danger", "حذف");
      btnJDel.type = "button";
      btnJDel.onclick = function () {
        store.hami.deleteQueueJob(cafeId, job.id).then(function () {
          refreshHamiData(true);
        });
      };
      jActs.appendChild(btnJRetry);
      jActs.appendChild(btnJDel);
      tdAct.appendChild(jActs);
      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    tblWrap.appendChild(tbl);
    panel.appendChild(tblWrap);
    root.appendChild(panel);
  }

  function renderHamiLogsSubTab(root) {
    var panel = el("div", "adm-panel");
    var head = el("div", "adm-panel-head");
    head.appendChild(el("h3", "adm-panel-title", "تاریخچه و لاگ کامل فراخوانی‌های API حامی (Audit Log)"));
    var btnRef = el("button", "adm-btn adm-btn-sm", "بروزرسانی لاگ‌ها");
    btnRef.type = "button";
    btnRef.onclick = function () { refreshHamiData(true); };
    head.appendChild(btnRef);
    panel.appendChild(head);

    if (!hamiState.logs.length) {
      panel.appendChild(el("div", "adm-empty", "هنوز هیچ تراکنش API با حامی ثبت نشده است."));
      root.appendChild(panel);
      return;
    }

    var list = el("div", "adm-prod-list");
    hamiState.logs.slice(0, 80).forEach(function (lg) {
      var det = el("details", "adm-details");
      var sum = el("summary");
      var left = el("span");
      left.appendChild(el("span", lg.ok ? "adm-hami-pill adm-hami-pill--confirmed" : "adm-hami-pill adm-hami-pill--failed", lg.ok ? ("OK " + (lg.responseStatus || 200)) : ("ERR " + (lg.responseStatus || 0))));
      left.appendChild(document.createTextNode("  " + lg.direction + " • " + lg.action + "  "));
      var urlBdi = el("bdi", "adm-prod-meta", (lg.method || "") + " " + (lg.url || ""));
      urlBdi.dir = "ltr";
      left.appendChild(urlBdi);
      sum.appendChild(left);
      sum.appendChild(el("span", "adm-prod-meta", formatFaTime(lg.createdAt) + " (" + (lg.durationMs || 0) + "ms)"));
      det.appendChild(sum);

      var dBody = el("div", "adm-details-body");
      if (lg.error) {
        dBody.appendChild(el("div", "adm-info-banner adm-info-banner--warn", "خطا: " + lg.error));
      }
      dBody.appendChild(el("div", "adm-label", "Request Payload:"));
      var preReq = el("pre", "adm-code-pre", JSON.stringify(lg.request || {}, null, 2));
      dBody.appendChild(preReq);
      dBody.appendChild(el("div", "adm-label", "Response Payload:"));
      var preRes = el("pre", "adm-code-pre", JSON.stringify(lg.response || {}, null, 2));
      dBody.appendChild(preRes);
      det.appendChild(dBody);
      list.appendChild(det);
    });
    panel.appendChild(list);
    root.appendChild(panel);
  }

  function switchTab(tabId) {
    activeTab = tabId;
    closeMobileDrawer();
    if (tabId === "sales") {
      refreshCachedLedger(function () {
        if (activeTab === "sales" && !isModalOpen()) renderMain();
      });
    } else if (tabId === "hami") {
      refreshHamiData(true);
    }
    renderMain();
  }

  function updateSidebarAndTopbarCounts(merged) {
    var nav = document.getElementById("admNav");
    var tabs = getTabsList();
    var orders = bus ? bus.getOrders(cafeId) : [];
    var activeOrders = orders.filter(function (o) { return o.status === "new" || o.status === "preparing" || o.status === "ready"; }).length;
    var hamiIssues = (hamiState.stats && ((hamiState.stats.queuePending || 0) + (hamiState.stats.queueFailed || 0))) || 0;

    if (nav) {
      clear(nav);
      tabs.forEach(function (t) {
        var b = el("button", "adm-nav-btn" + (activeTab === t.id ? " is-active" : ""));
        b.type = "button";
        b.setAttribute("data-tab", t.id);
        var lbl = el("span", "adm-nav-label");
        lbl.appendChild(el("span", null, t.icon));
        lbl.appendChild(el("span", null, t.label));
        b.appendChild(lbl);

        if (t.id === "orders" && activeOrders > 0) {
          b.appendChild(el("span", "adm-nav-badge is-pulse", String(activeOrders)));
        } else if (t.id === "products") {
          b.appendChild(el("span", "adm-nav-badge", String(merged.items.length)));
        } else if (t.id === "hami" && hamiIssues > 0) {
          b.appendChild(el("span", "adm-nav-badge is-pulse", String(hamiIssues)));
        }

        b.onclick = function () { switchTab(t.id); };
        nav.appendChild(b);
      });
    }

    var pageTitle = document.getElementById("admPageTitle");
    var currentTabObj = tabs.filter(function (t) { return t.id === activeTab; })[0] || tabs[0];
    if (pageTitle) pageTitle.textContent = currentTabObj.label;

    var brandNameEl = document.getElementById("admBrandName");
    if (brandNameEl) brandNameEl.textContent = merged.info.name || profile.siteTitle;

    var liveOrdBtn = document.getElementById("admLiveOrdersBtn");
    if (liveOrdBtn) {
      liveOrdBtn.textContent = activeOrders > 0 ? "🧾 سفارش فعال (" + activeOrders + ")" : "🧾 سفارش‌ها";
      liveOrdBtn.className = "adm-btn adm-btn-sm" + (activeOrders > 0 ? " adm-btn-danger" : "");
    }
  }

  function renderMain() {
    var root = document.getElementById("admContent");
    if (!root) return;

    var merged = getMergedState();
    updateSidebarAndTopbarCounts(merged);

    clear(root);
    if (activeTab === "dashboard") renderDashboard(root, merged);
    else if (activeTab === "orders") renderOrders(root, merged);
    else if (activeTab === "sales") renderSales(root, merged);
    else if (activeTab === "products") renderProducts(root, merged);
    else if (activeTab === "categories") renderCategories(root, merged);
    else if (activeTab === "info") renderInfo(root, merged);
    else if (activeTab === "appearance") renderAppearance(root);
    else if (activeTab === "surveys") renderSurveys(root);
    else if (activeTab === "accounts") renderAccounts(root);
    else if (activeTab === "hami") renderHami(root, merged);
    else if (activeTab === "settings") renderSettings(root, merged);
  }

  /* ========= Login Screen & App Shell ========= */

  function renderLoginScreen(container) {
    clear(container);
    clearInterval(lockTickTimer);

    var scr = el("div", "adm-login-screen");
    var card = el("div", "adm-login-card");
    card.appendChild(el("div", "adm-login-badge", "☕"));
    card.appendChild(el("h1", "adm-login-title", "پنل سیستم کافی شاپ — " + profile.siteTitle));
    card.appendChild(el("p", "adm-login-sub", "برای مدیریت منو، قیمت‌ها، موجودی، دریافت سفارش‌ها و گزارش فروش وارد شوید."));

    var dotsWrap = el("div", "adm-pin-dots");
    var dots = [];
    for (var d = 0; d < 6; d++) {
      var dot = el("span", "adm-pin-dot");
      dots.push(dot);
      dotsWrap.appendChild(dot);
    }
    card.appendChild(dotsWrap);

    var form = el("form");
    form.noValidate = true;

    var inPin = el("input", "adm-input adm-pin-input-hidden");
    inPin.type = "password";
    inPin.inputMode = "numeric";
    inPin.dir = "ltr";
    inPin.id = "admPinInput";
    inPin.placeholder = "پین ورود را وارد کنید";
    inPin.autocomplete = "current-password";
    inPin.maxLength = 8;
    form.appendChild(inPin);

    function syncDots() {
      var len = store.normalizeDigits(inPin.value).trim().length;
      for (var i = 0; i < dots.length; i++) {
        dots[i].classList.toggle("is-filled", i < len);
        dots[i].style.display = i < 4 || i < len ? "inline-block" : "none";
      }
    }
    inPin.addEventListener("input", syncDots);
    syncDots();

    // Touch-friendly Keypad
    var keypad = el("div", "adm-keypad");
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "پاک", "0", "⌫"].forEach(function (k) {
      var btn = el("button", "adm-key-btn" + (k === "پاک" || k === "⌫" ? " adm-key-btn--clear" : ""), k);
      btn.type = "button";
      btn.onclick = function () {
        if (k === "پاک") {
          inPin.value = "";
        } else if (k === "⌫") {
          inPin.value = inPin.value.slice(0, -1);
        } else if (inPin.value.length < 8) {
          inPin.value += k;
        }
        syncDots();
        inPin.focus();
      };
      keypad.appendChild(btn);
    });
    form.appendChild(keypad);

    var remRow = el("div", "adm-field");
    var remLbl = el("label", "adm-switch");
    var remChk = el("input");
    remChk.type = "checkbox";
    remChk.checked = false;
    remLbl.appendChild(remChk);
    remLbl.appendChild(el("span", null, "به خاطر سپردن این دستگاه (۲۴ ساعت)"));
    remRow.appendChild(remLbl);
    form.appendChild(remRow);

    var err = el("div", "adm-error-box");
    form.appendChild(err);

    var sub = el("button", "adm-btn adm-btn-primary");
    sub.type = "submit";
    sub.style.width = "100%";
    sub.textContent = "ورود به پنل مدیریت";
    form.appendChild(sub);

    function refreshLockDisplay() {
      var st = store.getLockStatus(cafeId);
      if (st.locked) {
        err.textContent = "ورود موقتاً مسدود است. لطفاً " + st.remainingSec + " ثانیه صبر کنید.";
        err.style.display = "block";
        sub.disabled = true;
      } else {
        sub.disabled = false;
      }
    }
    refreshLockDisplay();
    lockTickTimer = setInterval(function () {
      var st = store.getLockStatus(cafeId);
      if (st.locked) {
        refreshLockDisplay();
      } else if (sub.disabled) {
        err.style.display = "none";
        sub.disabled = false;
      }
    }, 1000);

    form.onsubmit = function (e) {
      e.preventDefault();
      err.style.display = "none";
      sub.disabled = true;
      store.verifyPin(cafeId, inPin.value, remChk.checked).then(function (res) {
        sub.disabled = false;
        if (!res || !res.ok) {
          err.textContent = (res && res.error) || "پین واردشده نادرست است.";
          err.style.display = "block";
          inPin.value = "";
          syncDots();
          refreshLockDisplay();
          inPin.focus();
          return;
        }
        clearInterval(lockTickTimer);
        hydrateServerSessionData();
        renderAppShell();
      });
    };

    card.appendChild(form);

    if (store.isDefaultPin(cafeId)) {
      card.appendChild(el("div", "adm-login-hint", "پین پیش‌فرض اولیه: 1234 — لطفاً بلافاصله پس از ورود از بخش «امنیت و پین» آن را تغییر دهید."));
    }

    var backMenu = el("div");
    backMenu.style.marginTop = "14px";
    var bLink = el("a", "adm-btn adm-btn-sm", "بازگشت به منوی کافه");
    bLink.href = profile.menuUrl;
    backMenu.appendChild(bLink);
    card.appendChild(backMenu);

    scr.appendChild(card);
    container.appendChild(scr);
    setTimeout(function () { inPin.focus(); }, 60);
  }

  function hydrateServerSessionData() {
    if (!store.isServerMode || !store.isServerMode()) return;
    if (store.syncConfigFromServer) {
      store.syncConfigFromServer(cafeId).then(function () {
        cfg = store.load(cafeId);
        if (!isModalOpen() && activeTab !== "hami") renderMain();
      });
    }
    if (store.isAuthenticated(cafeId)) {
      if (store.fetchSecurityMeta) store.fetchSecurityMeta(cafeId);
      if (bus && bus.syncOrdersFromServer) {
        bus.syncOrdersFromServer(cafeId, "admin").then(function () {
          handleIncomingOrderEvents();
        });
      }
      if (bus && bus.syncLedgerFromServer) {
        bus.syncLedgerFromServer(cafeId).then(function (ld) {
          if (ld) cachedLedger = ld;
          if (activeTab === "sales" && !isModalOpen()) renderMain();
        });
      }
      refreshHamiData(true);
    }
    if (!eventDisconnect && store.connectEvents) {
      eventDisconnect = store.connectEvents(cafeId, function (ev) {
        if (!ev || !ev.type) return;
        if (ev.type === "config-updated") {
          store.syncConfigFromServer(cafeId).then(function () {
            cfg = store.load(cafeId);
            if (!isModalOpen() && activeTab !== "hami") renderMain();
            else updateSidebarAndTopbarCounts(getMergedState());
          });
        } else if (ev.type === "orders-updated") {
          if (bus && bus.syncOrdersFromServer) {
            var mode = store.isAuthenticated(cafeId) ? "admin" : "customer";
            bus.syncOrdersFromServer(cafeId, mode).then(function () {
              handleIncomingOrderEvents();
              if (activeTab === "hami" && hamiState.subTab !== "config" && hamiState.subTab !== "mappings" && !isModalOpen()) {
                refreshHamiData(true);
              }
            });
          }
        } else if (ev.type === "ledger-updated") {
          if (store.isAuthenticated(cafeId) && bus && bus.syncLedgerFromServer) {
            bus.syncLedgerFromServer(cafeId).then(function (ld) {
              if (ld) cachedLedger = ld;
              if (activeTab === "sales" && !isModalOpen()) renderMain();
            });
          }
        }
      });
    }
  }

  function renderAppShell() {
    document.title = "پنل مدیریت سیستم کافی شاپ | " + profile.siteTitle;
    var accent = (profile.defaultTheme && profile.defaultTheme.accent) || "#f59e0b";
    document.documentElement.style.setProperty("--adm-accent", accent);
    if (profile.defaultTheme && profile.defaultTheme.accentText) {
      document.documentElement.style.setProperty("--adm-accent-text", profile.defaultTheme.accentText);
    }

    var container = document.getElementById("admRoot");
    if (!container) return;

    if (!store.isAuthenticated(cafeId)) {
      renderLoginScreen(container);
      return;
    }

    clear(container);
    clearInterval(lockTickTimer);

    var shell = el("div", "adm-shell");
    var overlay = el("div", "adm-drawer-overlay");
    overlay.id = "admDrawerOverlay";
    overlay.onclick = closeMobileDrawer;

    var sidebar = el("aside", "adm-sidebar");
    sidebar.id = "admSidebar";

    var brand = el("div", "adm-brand");
    brand.appendChild(el("div", "adm-brand-logo", "☕"));
    var bTxt = el("div");
    var bNm = el("div", "adm-brand-name", profile.siteTitle);
    bNm.id = "admBrandName";
    bTxt.appendChild(bNm);
    bTxt.appendChild(el("div", "adm-brand-role", "پنل اختصاصی imadmin"));
    brand.appendChild(bTxt);
    sidebar.appendChild(brand);

    var nav = el("nav", "adm-nav");
    nav.id = "admNav";
    sidebar.appendChild(nav);

    var sFoot = el("div", "adm-sidebar-foot");
    var viewMenu = el("a", "adm-btn", "مشاهده منوی زنده ↗");
    viewMenu.href = profile.menuUrl;
    viewMenu.target = "_blank";

    var lockBtn = el("button", "adm-btn adm-btn-amber", "🔒 قفل فوری پنل");
    lockBtn.type = "button";
    lockBtn.onclick = function () {
      store.lockNow(cafeId);
      renderAppShell();
    };

    var logoutBtn = el("button", "adm-btn adm-btn-danger", "خروج از پنل");
    logoutBtn.type = "button";
    logoutBtn.onclick = function () {
      store.logout(cafeId);
      renderAppShell();
    };
    sFoot.appendChild(viewMenu);
    sFoot.appendChild(lockBtn);
    sFoot.appendChild(logoutBtn);
    sidebar.appendChild(sFoot);

    var main = el("div", "adm-main");
    var topbar = el("header", "adm-topbar");
    var tbRight = el("div", "adm-topbar-right");
    var mToggle = el("button", "adm-menu-toggle", "☰");
    mToggle.type = "button";
    mToggle.setAttribute("aria-label", "منو");
    mToggle.onclick = function () {
      sidebar.classList.toggle("is-open");
      overlay.classList.toggle("is-open");
    };
    var pTitle = el("h2", "adm-page-title", "داشبورد زنده");
    pTitle.id = "admPageTitle";
    tbRight.appendChild(mToggle);
    tbRight.appendChild(pTitle);

    var tbActs = el("div", "adm-topbar-actions");
    var liveOrdersBtn = el("button", "adm-btn adm-btn-sm", "🧾 سفارش‌ها");
    liveOrdersBtn.id = "admLiveOrdersBtn";
    liveOrdersBtn.type = "button";
    liveOrdersBtn.onclick = function () { switchTab("orders"); };

    var soundBtn = el("button", "adm-btn adm-btn-sm", soundEnabled ? "🔔 صدا: روشن" : "🔕 صدا: خاموش");
    soundBtn.type = "button";
    soundBtn.onclick = function () {
      soundEnabled = !soundEnabled;
      soundBtn.textContent = soundEnabled ? "🔔 صدا: روشن" : "🔕 صدا: خاموش";
      if (soundEnabled) playChime();
    };

    var qPos = el("button", "adm-btn adm-btn-sm adm-btn-primary", "+ سفارش حضوری");
    qPos.type = "button";
    qPos.onclick = function () { openBaristaOrderModal(getMergedState()); };

    var qLock = el("button", "adm-btn adm-btn-sm", "🔒 قفل");
    qLock.type = "button";
    qLock.onclick = function () {
      store.lockNow(cafeId);
      renderAppShell();
    };

    var qView = el("a", "adm-btn adm-btn-sm", "منوی زنده ↗");
    qView.href = profile.menuUrl;
    qView.target = "_blank";

    [liveOrdersBtn, soundBtn, qPos, qView, qLock].forEach(function (x) { tbActs.appendChild(x); });

    topbar.appendChild(tbRight);
    topbar.appendChild(tbActs);

    var content = el("main", "adm-content");
    content.id = "admContent";

    main.appendChild(topbar);
    main.appendChild(content);

    shell.appendChild(overlay);
    shell.appendChild(sidebar);
    shell.appendChild(main);
    container.appendChild(shell);

    var mBackdrop = el("div", "adm-modal-backdrop");
    mBackdrop.id = "admModalBackdrop";
    var mBox = el("div", "adm-modal");
    var mHead = el("div", "adm-modal-head");
    var mTitle = el("h3", "adm-modal-title");
    mTitle.id = "admModalTitle";
    var mClose = el("button", "adm-btn adm-btn-sm", "×");
    mClose.type = "button";
    mClose.onclick = closeModal;
    mHead.appendChild(mTitle);
    mHead.appendChild(mClose);

    var mBody = el("div", "adm-modal-body");
    mBody.id = "admModalBody";
    var mFoot = el("div", "adm-modal-foot");
    mFoot.id = "admModalFoot";
    mBox.appendChild(mHead);
    mBox.appendChild(mBody);
    mBox.appendChild(mFoot);
    mBackdrop.appendChild(mBox);
    mBackdrop.onclick = function (e) {
      if (e.target === mBackdrop) closeModal();
    };
    container.appendChild(mBackdrop);

    var toast = el("div", "adm-toast");
    toast.id = "admToast";
    container.appendChild(toast);

    renderMain();
  }

  function handleIncomingOrderEvents() {
    if (!bus) return;
    var orders = bus.getOrders(cafeId);
    var hasBrandNew = false;
    orders.forEach(function (o) {
      if (!seenOrderIds[o.id]) {
        seenOrderIds[o.id] = true;
        if (orderWatchInitialized && o.status === "new") {
          hasBrandNew = true;
        }
      }
    });
    orderWatchInitialized = true;
    if (hasBrandNew) {
      playChime();
      showToast("🔔 سفارش جدید در سیستم کافی شاپ دریافت شد!");
    }

    refreshCachedLedger(function () {
      if (store.isAuthenticated(cafeId) && !isModalOpen() && activeTab === "sales") {
        renderMain();
      }
    });

    if (store.isAuthenticated(cafeId)) {
      if (!isModalOpen() && (activeTab === "dashboard" || activeTab === "orders")) {
        renderMain();
      } else {
        updateSidebarAndTopbarCounts(getMergedState());
      }
    }
  }

  function onUserActivity() {
    var now = Date.now();
    if (now - lastTouchAt > 15000 && store.isAuthenticated(cafeId)) {
      lastTouchAt = now;
      store.touchSession(cafeId);
    }
  }

  function boot() {
    store.ensureAuthInitialized(cafeId).then(function () {
      if (bus) {
        bus.getOrders(cafeId).forEach(function (o) { seenOrderIds[o.id] = true; });
        orderWatchInitialized = true;
        refreshCachedLedger();
      }
      hydrateServerSessionData();
      renderAppShell();
    });

    if (store.subscribe) {
      store.subscribe(cafeId, function (_newCfg, meta) {
        if (!meta || !meta.type) return;
        if (meta.type === "auth-expired") {
          renderAppShell();
          return;
        }
        if (meta.type === "hami-sync-result" && meta.syncSummary) {
          var sm = meta.syncSummary;
          if (!sm.skipped) {
            var totalOk = (sm.categories || 0) + (sm.products || 0) + (sm.prices || 0) + (sm.availability || 0);
            if (sm.failed > 0) {
              showToast("⚠️ همگام‌سازی با حامی: " + totalOk + " موفق، " + sm.failed + " خطا (در صف تکرار)");
            } else if (totalOk > 0) {
              showToast("🔌 تغییرات هم‌زمان به حامی ارسال شد");
            }
            if (store.isAuthenticated(cafeId) && (activeTab !== "hami" || (hamiState.subTab !== "config" && hamiState.subTab !== "mappings"))) {
              refreshHamiData(activeTab === "hami");
            }
          }
        }
      });
    }

    if (bus) {
      bus.subscribe(handleIncomingOrderEvents);
    }
    setInterval(handleIncomingOrderEvents, 2500);

    ["pointerdown", "keydown", "click"].forEach(function (evt) {
      document.addEventListener(evt, onUserActivity, { passive: true });
    });
    clearInterval(sessionCheckTimer);
    sessionCheckTimer = setInterval(function () {
      var hasShell = Boolean(document.getElementById("admNav"));
      if (hasShell && !store.isAuthenticated(cafeId)) {
        renderAppShell();
      }
    }, 15000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);

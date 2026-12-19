(function (global) {
  "use strict";

  // Redirect cafe.ir/#imadmin or cafe.ir/?imadmin to imadmin/index.html
  try {
    var searchParams = new URLSearchParams(global.location.search || "");
    if (global.location.hash === "#imadmin" || searchParams.has("imadmin")) {
      global.location.replace("imadmin/index.html");
      return;
    }
  } catch (e) {
    // ignore URL errors
  }

  var store = global.CafeAdminStore;
  var siteId = global.CAFE_ADMIN_SITE_ID || (global.CAFE_ORDER_CONFIG && global.CAFE_ORDER_CONFIG.cafeId);
  if (!store || !siteId) return;

  var cfg = store.load(siteId);
  var initialUpdatedAt = cfg.updatedAt || null;

  function cleanText(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function normKey(s) {
    return cleanText(store.normalizeDigits(s))
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/ة/g, "ه")
      .replace(/[أإآ]/g, "ا")
      .toLowerCase();
  }

  function resolveSiteImg(src) {
    var s = String(src || "").trim();
    if (!s) return "../shared-images/espresso.jpg";
    return s;
  }

  function isDarkSite() {
    if (siteId === "ansoo" || siteId === "august") return true;
    if (siteId === "template") {
      return document.documentElement.getAttribute("data-theme") === "dark";
    }
    return false;
  }

  function injectRuntimeStyles() {
    if (document.getElementById("coAdminRuntimeStyles")) return;
    var st = document.createElement("style");
    st.id = "coAdminRuntimeStyles";
    st.textContent =
      ".co-admin-hidden { display: none !important; }\n" +
      ".co-card-unavailable { position: relative !important; overflow: hidden !important; }\n" +
      ".co-card-unavailable > :not(.co-stamp-overlay) { opacity: 0.54 !important; filter: grayscale(0.55) !important; transition: opacity 0.2s ease, filter 0.2s ease; }\n" +
      ".co-stamp-overlay { position: absolute; inset: 0; z-index: 15; display: flex; align-items: center; justify-content: center; pointer-events: none; padding: 10px; }\n" +
      ".co-stamp-box { position: relative; display: inline-flex; flex-direction: column; align-items: center; justify-content: center; min-width: 106px; min-height: 76px; padding: 8px 16px; border: 3.5px solid #dc2626; border-radius: 10px; background: rgba(254, 242, 242, 0.92); color: #b91c1c; transform: rotate(-11deg); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22), 0 0 0 2px rgba(220, 38, 38, 0.25); text-align: center; letter-spacing: 0.3px; backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }\n" +
      ".co-stamp-box::before { content: ''; position: absolute; inset: 4px; border: 1.5px dashed rgba(185, 28, 28, 0.72); border-radius: 6px; pointer-events: none; }\n" +
      ".co-stamp-main { font-size: 17px; font-weight: 900; line-height: 1.25; white-space: nowrap; }\n" +
      ".co-stamp-sub { font-size: 10px; font-weight: 800; opacity: 0.86; border-top: 1px solid rgba(185, 28, 28, 0.35); margin-top: 3px; padding-top: 2px; letter-spacing: 0.8px; white-space: nowrap; }\n" +
      ".co-stamp-box--dark, html[data-theme='dark'] .co-stamp-box { background: rgba(26, 11, 13, 0.9); color: #f87171; border-color: #ef4444; box-shadow: 0 6px 22px rgba(0, 0, 0, 0.48), 0 0 0 2px rgba(239, 68, 68, 0.3); }\n" +
      ".co-stamp-box--dark::before, html[data-theme='dark'] .co-stamp-box::before { border-color: rgba(248, 113, 113, 0.65); }\n" +
      ".co-stamp-box--dark .co-stamp-sub, html[data-theme='dark'] .co-stamp-box .co-stamp-sub { border-top-color: rgba(248, 113, 113, 0.35); }\n" +
      ".co-stamp-box--compact { min-width: 90px; min-height: 54px; padding: 5px 12px; border-width: 3px; }\n" +
      ".co-stamp-box--compact .co-stamp-main { font-size: 14px; }\n" +
      ".co-stamp-box--compact .co-stamp-sub { font-size: 9px; margin-top: 2px; padding-top: 1px; }\n" +
      ".co-site-banner { margin: 8px auto 12px; max-width: 1140px; padding: 10px 16px; border-radius: 14px; background: color-mix(in srgb, var(--co-accent, #f59e0b) 14%, transparent); border: 1px solid color-mix(in srgb, var(--co-accent, #f59e0b) 35%, transparent); color: inherit; font-size: 13px; font-weight: 700; text-align: center; line-height: 1.65; }\n" +
      "body.co-ordering-disabled .co-qty-box, body.co-ordering-disabled .co-fab-bar, body.co-ordering-disabled [data-action='add'], body.co-ordering-disabled button[id^='AddBtn'], body.co-ordering-disabled [data-qty-wrap], body.co-ordering-disabled div[id^='AddNumbericBtn'], body.co-ordering-disabled #Complete_Kharid, body.co-ordering-disabled #basketsss { display: none !important; }\n";
    (document.head || document.documentElement).appendChild(st);
  }

  function applyUnavailableStamp(cardEl, isUnavailable, isEn, compact) {
    if (!cardEl) return;

    // Clean any legacy Florence unavailable.png image or brightness/opacity hacks
    var legacyImgs = cardEl.querySelectorAll("img[src*='unavailable.png']");
    for (var i = 0; i < legacyImgs.length; i++) {
      if (legacyImgs[i].parentNode) legacyImgs[i].parentNode.removeChild(legacyImgs[i]);
    }
    var legacyDim1 = cardEl.querySelector(".fdfdf");
    if (legacyDim1 && legacyDim1.style) {
      legacyDim1.style.opacity = "";
      legacyDim1.style.filter = "";
    }
    var legacyDim2 = cardEl.querySelector(".card-body");
    if (legacyDim2 && legacyDim2.style) {
      legacyDim2.style.opacity = "";
      legacyDim2.style.filter = "";
    }

    var existingOv = cardEl.querySelector(".co-stamp-overlay");
    if (existingOv && existingOv.parentNode) {
      existingOv.parentNode.removeChild(existingOv);
    }

    var oldBadges = cardEl.querySelectorAll(".co-admin-unavail-badge");
    for (var b = 0; b < oldBadges.length; b++) {
      if (oldBadges[b].parentNode) oldBadges[b].parentNode.removeChild(oldBadges[b]);
    }

    if (!isUnavailable) {
      cardEl.classList.remove("co-card-unavailable", "co-admin-card-unavailable");
      cardEl.removeAttribute("data-co-unavailable");
      return;
    }

    cardEl.classList.add("co-card-unavailable");
    cardEl.setAttribute("data-co-unavailable", "true");

    var ap = cfg.appearance || {};
    var mainTxt = isEn ? (ap.stampEnText || "OUT OF STOCK") : (ap.stampText || "ناموجود");
    var subTxt = isEn ? "SOLD OUT" : "تمام شد";

    var overlay = document.createElement("div");
    overlay.className = "co-stamp-overlay";
    overlay.setAttribute("aria-hidden", "true");

    var box = document.createElement("div");
    box.className =
      "co-stamp-box" +
      (isDarkSite() ? " co-stamp-box--dark" : "") +
      (compact ? " co-stamp-box--compact" : "");

    var mEl = document.createElement("span");
    mEl.className = "co-stamp-main";
    mEl.textContent = mainTxt;

    var sEl = document.createElement("span");
    sEl.className = "co-stamp-sub";
    sEl.textContent = subTxt;

    box.appendChild(mEl);
    box.appendChild(sEl);
    overlay.appendChild(box);
    cardEl.appendChild(overlay);
  }

  function applyAppearanceVars() {
    var ap = cfg.appearance || {};
    var info = cfg.info || {};
    var rootStyle = document.documentElement.style;

    if (ap.accent) {
      rootStyle.setProperty("--co-accent", ap.accent);
      if (siteId === "ansoo") rootStyle.setProperty("--accent", ap.accent);
      if (siteId === "august") rootStyle.setProperty("--aug-accent", ap.accent);
      if (siteId === "naya") {
        rootStyle.setProperty("--naya-forest", ap.accent);
        rootStyle.setProperty("--naya-terracotta", ap.accent);
      }
      if (siteId === "florence") {
        rootStyle.setProperty("--primary-color", ap.accent);
      }
      if (siteId === "template") {
        rootStyle.setProperty("--accent", ap.accent);
      }
      if (siteId === "brioche") {
        rootStyle.setProperty("--primary-color", ap.accent);
        rootStyle.setProperty("--secondary-color", ap.accent);
      }
    }

    if (ap.background) {
      if (siteId === "ansoo") rootStyle.setProperty("--bg-canvas", ap.background);
      if (siteId === "august") rootStyle.setProperty("--aug-bg", ap.background);
      if (siteId === "naya") rootStyle.setProperty("--naya-bg", ap.background);
      if (siteId === "florence") rootStyle.setProperty("--primary-backcolor", ap.background);
      if (siteId === "template") rootStyle.setProperty("--bg-page", ap.background);
      if (siteId === "brioche") rootStyle.setProperty("--primary-backcolor", ap.background);
    }

    if (ap.surface) {
      if (siteId === "ansoo") rootStyle.setProperty("--bg-surface", ap.surface);
      if (siteId === "august") rootStyle.setProperty("--aug-surface", ap.surface);
      if (siteId === "naya") rootStyle.setProperty("--naya-surface", ap.surface);
      if (siteId === "florence") rootStyle.setProperty("--primary-backcolor-box", ap.surface);
      if (siteId === "template") rootStyle.setProperty("--bg-card", ap.surface);
      if (siteId === "brioche") rootStyle.setProperty("--primary-backcolor-box", ap.surface);
    }

    if (siteId === "template" && ap.defaultThemeMode) {
      global.CAFE_MENU_DEFAULT_THEME = ap.defaultThemeMode;
      document.documentElement.setAttribute("data-theme", ap.defaultThemeMode);
    }

    if (global.CAFE_ORDER_CONFIG) {
      if (ap.accent && global.CAFE_ORDER_CONFIG.theme) {
        global.CAFE_ORDER_CONFIG.theme.accent = ap.accent;
      }
      if (info.name && global.CAFE_ORDER_CONFIG.lang !== "en") {
        global.CAFE_ORDER_CONFIG.cafeName = info.name;
      } else if (info.enName && global.CAFE_ORDER_CONFIG.lang === "en") {
        global.CAFE_ORDER_CONFIG.cafeName = info.enName;
      }
      if (info.currency && global.CAFE_ORDER_CONFIG.lang !== "en") {
        global.CAFE_ORDER_CONFIG.currency = info.currency;
      }
    }

    global.CAFE_ADMIN_LIVE_INFO = Object.assign({}, info);
  }

  function renderAnnouncementBanner() {
    var info = cfg.info || {};
    var text = cleanText(info.bannerText);
    var show = info.showBanner !== false && Boolean(text);
    var existing = document.getElementById("coSiteBanner");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    if (!show || siteId === "florence") return;

    var banner = document.createElement("div");
    banner.id = "coSiteBanner";
    banner.className = "co-site-banner";
    banner.textContent = text;

    if (siteId === "ansoo") {
      var header = document.getElementById("header");
      if (header && header.parentNode) header.parentNode.insertBefore(banner, header.nextSibling);
    } else if (siteId === "august" || siteId === "naya") {
      var targetCol = document.querySelector("main .col-12.mt-2, main .col-12.mt-4, main .col-12.mt-5");
      if (targetCol) targetCol.insertBefore(banner, targetCol.firstChild);
    } else if (siteId === "template") {
      var cont = document.querySelector("main.container");
      if (cont) cont.insertBefore(banner, cont.firstChild);
    } else if (siteId === "brioche") {
      var fd = document.querySelector(".food-details .container");
      if (fd) fd.insertBefore(banner, fd.firstChild);
    }
  }

  /* ========= Synchronous Data Mutations (Template, August, Naya) ========= */

  function mutateTemplateData() {
    var d = global.CAFE_MENU_DATA;
    if (!d) return;
    d.cafe = Object.assign({}, d.cafe || {}, cfg.info || {});

    var hiddenCats = {};
    var catOv = cfg.categoryOverrides || {};
    d.categories = (d.categories || [])
      .filter(function (c) {
        if (c.id === "all") return true;
        var ov = catOv[c.id];
        if (ov && ov.hidden) {
          hiddenCats[c.id] = true;
          return false;
        }
        return true;
      })
      .map(function (c) {
        var ov = catOv[c.id];
        if (!ov || c.id === "all") return c;
        return Object.assign({}, c, {
          title: ov.name !== undefined ? ov.name : c.title,
          subtitle: ov.subtitle !== undefined ? ov.subtitle : c.subtitle,
          icon: ov.icon !== undefined ? ov.icon : c.icon,
        });
      });

    (cfg.customCategories || []).forEach(function (cc) {
      var ov = catOv[cc.id] || {};
      if (ov.hidden) {
        hiddenCats[cc.id] = true;
        return;
      }
      d.categories.push({
        id: cc.id,
        title: ov.name !== undefined ? ov.name : cc.name,
        subtitle: ov.subtitle !== undefined ? ov.subtitle : (cc.subtitle || ""),
        icon: ov.icon !== undefined ? ov.icon : (cc.icon || "✨"),
      });
    });

    var itemOv = cfg.itemOverrides || {};
    var nextProducts = [];
    (d.products || []).forEach(function (p) {
      var ov = itemOv["tpl_" + p.id] || {};
      var catId = String(ov.categoryId || p.category);
      if (ov.hidden || hiddenCats[catId]) return;
      var vars = Array.isArray(ov.variants) && ov.variants.length
        ? ov.variants
        : (Array.isArray(p.variants) && p.variants.length ? p.variants : null);
      var out = {
        id: p.id,
        category: catId,
        title: ov.name !== undefined ? ov.name : p.title,
        enTitle: ov.enName !== undefined ? ov.enName : p.enTitle,
        description: ov.description !== undefined ? ov.description : p.description,
        image: ov.image !== undefined ? ov.image : p.image,
        available: ov.available !== undefined ? Boolean(ov.available) : (p.available !== false),
      };
      if (vars && vars.length) {
        out.variants = vars.map(function (v) {
          return { label: v.label, price: store.parsePrice(v.price), icon: v.icon || "☕" };
        });
      } else {
        out.price = ov.price !== undefined ? store.parsePrice(ov.price) : store.parsePrice(p.price);
      }
      nextProducts.push(out);
    });

    (cfg.customItems || []).forEach(function (ci) {
      if (ci.hidden || hiddenCats[ci.categoryId]) return;
      var out = {
        id: String(ci.id),
        category: ci.categoryId,
        title: ci.name,
        enTitle: ci.enName || "",
        description: ci.description || "",
        image: resolveSiteImg(ci.image),
        available: ci.available !== false,
      };
      if (Array.isArray(ci.variants) && ci.variants.length) {
        out.variants = ci.variants.map(function (v) {
          return { label: v.label, price: store.parsePrice(v.price), icon: v.icon || "☕" };
        });
      } else {
        out.price = store.parsePrice(ci.price);
      }
      nextProducts.unshift(out);
    });

    d.products = nextProducts;
  }

  function mutateAugustData() {
    var d = global.AUGUST_MENU_DATA;
    if (!d) return;
    var catOv = cfg.categoryOverrides || {};
    var itemOv = cfg.itemOverrides || {};
    var hiddenCats = {};
    var catsById = {};
    var cats = [];
    var snapshotById = {};
    var snapshotByName = {};

    (d.categories || []).forEach(function (c) {
      var cov = catOv[c.id] || {};
      if (cov.hidden) {
        hiddenCats[String(c.id)] = true;
        return;
      }
      var catObj = {
        id: String(c.id),
        name: cov.name !== undefined ? cov.name : c.name,
        image: cov.image !== undefined ? resolveSiteImg(cov.image) : c.image,
        items: [],
      };
      cats.push(catObj);
      catsById[catObj.id] = catObj;
    });

    (cfg.customCategories || []).forEach(function (cc) {
      var cov = catOv[cc.id] || {};
      if (cov.hidden) {
        hiddenCats[String(cc.id)] = true;
        return;
      }
      var cObj = {
        id: String(cc.id),
        name: cov.name !== undefined ? cov.name : cc.name,
        image: cov.image !== undefined ? resolveSiteImg(cov.image) : resolveSiteImg(cc.image || "../shared-images/latte.jpg"),
        items: [],
      };
      cats.push(cObj);
      catsById[cObj.id] = cObj;
    });

    (d.categories || []).forEach(function (c) {
      (c.items || []).forEach(function (it) {
        var iov = itemOv[it.id] || {};
        var targetCatId = String(iov.categoryId || c.id);
        var isHidden = Boolean(iov.hidden) || Boolean(hiddenCats[targetCatId]);
        var merged = {
          id: it.id,
          name: iov.name !== undefined ? iov.name : it.name,
          origName: it.name,
          description: iov.description !== undefined ? iov.description : it.description,
          price: iov.price !== undefined ? store.formatPrice(iov.price) : it.price,
          image: iov.image !== undefined ? resolveSiteImg(iov.image) : it.image,
          available: iov.available !== undefined ? Boolean(iov.available) : true,
          hidden: isHidden,
        };
        snapshotById[String(it.id)] = merged;
        snapshotByName[normKey(it.name)] = merged;
        if (!isHidden && catsById[targetCatId]) {
          catsById[targetCatId].items.push(merged);
        }
      });
    });

    (cfg.customItems || []).forEach(function (ci) {
      var targetCatId = String(ci.categoryId || (cats[0] && cats[0].id) || "");
      if (ci.hidden || hiddenCats[targetCatId]) return;
      var targetCat = catsById[targetCatId] || cats[0];
      if (!targetCat) return;
      targetCat.items.unshift({
        id: ci.id,
        name: ci.name,
        description: ci.description || "",
        price: store.formatPrice(ci.price),
        image: resolveSiteImg(ci.image),
        available: ci.available !== false,
      });
    });

    global.AUGUST_BASE_SNAPSHOT = { byId: snapshotById, byName: snapshotByName };
    d.categories = cats;
  }

  function mutateNayaData() {
    var d = global.NAYA_MENU_DATA;
    if (!d) return;
    var catOv = cfg.categoryOverrides || {};
    var itemOv = cfg.itemOverrides || {};
    var hiddenCats = {};
    var catsById = {};
    var cats = [];
    var snapshotById = {};

    (d.categories || []).forEach(function (c) {
      var cov = catOv[c.id] || {};
      if (cov.hidden) {
        hiddenCats[String(c.id)] = true;
        return;
      }
      var catObj = {
        id: String(c.id),
        name: cov.name !== undefined ? cov.name : c.name,
        image: cov.image !== undefined ? resolveSiteImg(cov.image) : c.image,
        items: [],
      };
      cats.push(catObj);
      catsById[catObj.id] = catObj;
    });

    (cfg.customCategories || []).forEach(function (cc) {
      var cov = catOv[cc.id] || {};
      if (cov.hidden) {
        hiddenCats[String(cc.id)] = true;
        return;
      }
      var cObj = {
        id: String(cc.id),
        name: cov.name !== undefined ? cov.name : cc.name,
        image: cov.image !== undefined ? resolveSiteImg(cov.image) : resolveSiteImg(cc.image || "../shared-images/latte.jpg"),
        items: [],
      };
      cats.push(cObj);
      catsById[cObj.id] = cObj;
    });

    (d.categories || []).forEach(function (c) {
      (c.items || []).forEach(function (it) {
        var iov = itemOv[it.id] || {};
        var targetCatId = String(iov.categoryId || c.id);
        var isHidden = Boolean(iov.hidden) || Boolean(hiddenCats[targetCatId]);
        var merged = {
          id: String(it.id),
          name: iov.name !== undefined ? iov.name : it.name,
          description: iov.description !== undefined ? iov.description : it.description,
          price: iov.price !== undefined ? store.parsePrice(iov.price) : store.parsePrice(it.price),
          image: iov.image !== undefined ? resolveSiteImg(iov.image) : it.image,
          available: iov.available !== undefined ? Boolean(iov.available) : true,
          hidden: isHidden,
        };
        snapshotById[String(it.id)] = merged;
        if (!isHidden && catsById[targetCatId]) {
          catsById[targetCatId].items.push(merged);
        }
      });
    });

    (cfg.customItems || []).forEach(function (ci) {
      var targetCatId = String(ci.categoryId || (cats[0] && cats[0].id) || "");
      if (ci.hidden || hiddenCats[targetCatId]) return;
      var targetCat = catsById[targetCatId] || cats[0];
      if (!targetCat) return;
      targetCat.items.unshift({
        id: String(ci.id),
        name: ci.name,
        description: ci.description || "",
        price: store.parsePrice(ci.price),
        image: resolveSiteImg(ci.image),
        available: ci.available !== false,
      });
    });

    global.NAYA_BASE_SNAPSHOT = snapshotById;
    d.categories = cats;

    var byId = {};
    cats.forEach(function (cat) {
      cat.items.forEach(function (item) {
        byId[String(item.id)] = {
          id: String(item.id),
          name: item.name,
          description: item.description,
          price: Number(item.price) || 0,
          image: item.image,
          available: item.available !== false,
          categoryId: cat.id,
          categoryName: cat.name,
        };
      });
    });
    global.NAYA_MENU_BY_ID = byId;
  }

  /* ========= Post-DOM Adapters ========= */

  function applyAnsooDom() {
    var info = cfg.info || {};
    var isEn = document.documentElement.getAttribute("lang") === "en" || document.documentElement.getAttribute("dir") === "ltr";
    var curLabel = isEn ? " IRR" : " " + (info.currency || "ریال");

    var h1 = document.querySelector("#header header h1");
    if (h1) {
      var titleVal = isEn ? (info.enName || info.name) : info.name;
      if (titleVal) {
        h1.textContent = titleVal;
        document.title = titleVal;
      }
    }
    var enLinkWrap = document.querySelector("#header header b");
    if (enLinkWrap && info.showEnglishLink === false) {
      enLinkWrap.classList.add("co-admin-hidden");
    }

    var footer = document.querySelector(".footere");
    if (footer) {
      if (info.footerQuote !== undefined) {
        var linksWrap = footer.querySelector("span");
        var cloneLinks = linksWrap ? linksWrap.cloneNode(true) : null;
        footer.innerHTML = "";
        String(info.footerQuote).split("\n").forEach(function (line, i) {
          if (i > 0) footer.appendChild(document.createElement("br"));
          footer.appendChild(document.createTextNode(line));
        });
        footer.appendChild(document.createElement("br"));
        if (cloneLinks) footer.appendChild(cloneLinks);
      }
      var fLinks = footer.querySelectorAll("span a");
      if (fLinks[0] && info.foursquareUrl !== undefined) {
        if (!cleanText(info.foursquareUrl)) fLinks[0].classList.add("co-admin-hidden");
        else fLinks[0].href = info.foursquareUrl;
      }
      if (fLinks[1] && info.tripadvisorUrl !== undefined) {
        if (!cleanText(info.tripadvisorUrl)) fLinks[1].classList.add("co-admin-hidden");
        else fLinks[1].href = info.tripadvisorUrl;
      }
    }

    var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
    var navLinks = Array.prototype.slice.call(document.querySelectorAll("#header footer a[href^='#']"));
    var boxes = Array.prototype.slice.call(document.querySelectorAll("section.box"));
    var boxByCatId = {};
    var catOv = cfg.categoryOverrides || {};

    for (var ci = 0; ci < slides.length; ci++) {
      var catId = "ansoo_cat_" + ci;
      if (boxes[ci]) {
        boxes[ci].setAttribute("data-cat-id", catId);
        boxByCatId[catId] = boxes[ci];
      }
      var cov = catOv[catId];
      if (!cov) continue;
      var newCatName = isEn ? (cov.enName || cov.name) : cov.name;
      if (newCatName) {
        slides[ci].textContent = newCatName;
        if (navLinks[ci]) navLinks[ci].textContent = newCatName;
      }
      if (cov.hidden) {
        slides[ci].classList.add("co-admin-hidden");
        if (navLinks[ci]) navLinks[ci].classList.add("co-admin-hidden");
        if (boxes[ci]) boxes[ci].classList.add("co-admin-hidden");
      }
    }

    // Custom categories for Ansoo
    var navBlocks = document.querySelector("#header footer .blocks");
    var navClr = navBlocks ? navBlocks.querySelector(".clr") : null;
    var anchorTarget = document.querySelector("section.footere");
    (cfg.customCategories || []).forEach(function (cc) {
      var cov = catOv[cc.id] || {};
      if (cov.hidden) return;
      var anchorName = "eachpart_" + String(cc.id).replace(/[^a-zA-Z0-9_-]/g, "_");
      var label = isEn ? (cov.enName || cc.enName || cov.name || cc.name) : (cov.name || cc.name);

      if (navBlocks) {
        var pill = document.createElement("a");
        pill.href = "#" + anchorName;
        pill.textContent = label;
        if (navClr) navBlocks.insertBefore(pill, navClr);
        else navBlocks.appendChild(pill);
      }

      if (anchorTarget && anchorTarget.parentNode) {
        var aFix = document.createElement("a");
        aFix.className = "fix";
        aFix.name = anchorName;
        aFix.id = anchorName;

        var sl = document.createElement("div");
        sl.className = "slide";
        sl.textContent = label;

        var sec = document.createElement("section");
        sec.className = "box";
        sec.setAttribute("data-cat-id", cc.id);
        var bWrap = document.createElement("div");
        bWrap.className = "blocks";
        var clr = document.createElement("div");
        clr.className = "clr";
        clr.innerHTML = "<br/>";
        bWrap.appendChild(clr);
        sec.appendChild(bWrap);

        anchorTarget.parentNode.insertBefore(aFix, anchorTarget);
        anchorTarget.parentNode.insertBefore(sl, anchorTarget);
        anchorTarget.parentNode.insertBefore(sec, anchorTarget);
        boxByCatId[cc.id] = sec;
      }
    });

    var blocks = Array.prototype.slice.call(document.querySelectorAll(".box .blocks .block"));
    var itemOv = cfg.itemOverrides || {};
    for (var i = 0; i < blocks.length; i++) {
      var blk = blocks[i];
      var id = "ansoo_" + i;
      blk.setAttribute("data-co-id", id);
      var ov = itemOv[id];
      if (!ov) continue;

      if (ov.categoryId && boxByCatId[ov.categoryId]) {
        var destWrap = boxByCatId[ov.categoryId].querySelector(".blocks");
        if (destWrap && blk.parentNode !== destWrap) {
          var dClr = destWrap.querySelector(".clr");
          if (dClr) destWrap.insertBefore(blk, dClr);
          else destWrap.appendChild(blk);
        }
      }

      var tEl = blk.querySelector(".title");
      var ingerEl = blk.querySelector(".inger");
      var costEl = blk.querySelector(".cost");
      var imgEl = blk.querySelector("img");
      if (tEl && (ov.name !== undefined || ov.enName !== undefined)) {
        tEl.textContent = isEn ? (ov.enName || ov.name) : ov.name;
      }
      var descToSet = isEn ? (ov.enDescription !== undefined ? ov.enDescription : ov.description) : ov.description;
      if (ingerEl && descToSet !== undefined) {
        var foundText = false;
        for (var n = ingerEl.firstChild; n; n = n.nextSibling) {
          if (n.nodeType === 3) {
            n.textContent = descToSet;
            foundText = true;
            break;
          }
        }
        if (!foundText && descToSet) {
          ingerEl.insertBefore(document.createTextNode(descToSet), ingerEl.firstChild);
        }
      }
      if (costEl && ov.price !== undefined) {
        costEl.textContent = store.formatPrice(ov.price) + curLabel;
      }
      if (imgEl && ov.image) imgEl.src = resolveSiteImg(ov.image);
      if (ov.hidden) blk.classList.add("co-admin-hidden");
      if (ov.available === false) {
        applyUnavailableStamp(blk, true, isEn, false);
      }
    }

    (cfg.customItems || []).forEach(function (ciItem) {
      if (ciItem.hidden) return;
      var targetBox = boxByCatId[ciItem.categoryId] || boxes[0];
      if (!targetBox) return;
      var wrap = targetBox.querySelector(".blocks");
      if (!wrap) return;
      var clr = wrap.querySelector(".clr");

      var div = document.createElement("div");
      div.className = "block";
      div.setAttribute("data-co-id", ciItem.id);

      var im = document.createElement("img");
      im.src = resolveSiteImg(ciItem.image);
      im.alt = isEn ? (ciItem.enName || ciItem.name) : ciItem.name;
      im.loading = "lazy";
      div.appendChild(im);

      var btxt = document.createElement("div");
      btxt.className = "btxt";
      var spTitle = document.createElement("span");
      spTitle.className = "title";
      spTitle.textContent = isEn ? (ciItem.enName || ciItem.name) : ciItem.name;
      btxt.appendChild(spTitle);

      var ing = document.createElement("div");
      ing.className = "inger";
      var descVal = isEn ? (ciItem.enDescription || ciItem.description) : ciItem.description;
      if (descVal) ing.appendChild(document.createTextNode(descVal));
      ing.appendChild(document.createElement("br"));
      var spCost = document.createElement("span");
      spCost.className = "cost";
      spCost.textContent = store.formatPrice(ciItem.price) + curLabel;
      ing.appendChild(spCost);
      btxt.appendChild(ing);
      div.appendChild(btxt);

      if (clr) wrap.insertBefore(div, clr);
      else wrap.appendChild(div);

      if (ciItem.available === false) {
        applyUnavailableStamp(div, true, isEn, false);
      }
    });
  }

  function applyAugustDom() {
    var info = cfg.info || {};
    var isProducts = location.pathname.indexOf("products.html") !== -1;
    var navTitle = document.querySelector("nav h6");
    if (info.name) {
      if (navTitle && !isProducts) navTitle.textContent = info.name;
      if (!isProducts) document.title = info.name;
    }
    var sloganP = document.querySelector(".bg-slogan p");
    if (sloganP && info.slogan !== undefined) sloganP.textContent = info.slogan;

    var about = document.getElementById("aboutUs");
    if (about) {
      var bEl = about.querySelector("b.text-light");
      if (bEl && info.name) bEl.textContent = info.name;
      var taglineEl = document.getElementById("augAboutTagline");
      if (taglineEl && info.tagline !== undefined) {
        taglineEl.textContent = info.tagline;
        taglineEl.style.display = info.tagline ? "" : "none";
      }
      var hoursEl = document.getElementById("augAboutHours");
      if (hoursEl && info.hours !== undefined) hoursEl.textContent = info.hours;
      var addrEl = document.getElementById("augAboutAddress");
      if (addrEl && info.address !== undefined) addrEl.textContent = info.address;
      var pLink = about.querySelector("a");
      if (pLink && info.phone !== undefined) {
        var digits = store.normalizeDigits(info.phone).replace(/\D/g, "");
        pLink.href = digits.length >= 6 ? "tel:" + digits : "javascript:void(0)";
        pLink.innerHTML = "";
        pLink.appendChild(document.createTextNode(" " + info.phone + " "));
        var ic = document.createElement("i");
        ic.className = "fa fa-phone fa-flip-horizontal text-success mt-2";
        pLink.appendChild(ic);
      }
    }

    var catOv = cfg.categoryOverrides || {};
    document.querySelectorAll(".col-6.col-md-4").forEach(function (col) {
      var a = col.querySelector("a[href^='products.html?cat=']");
      if (!a) return;
      var m = (a.getAttribute("href") || "").match(/cat=([^&]+)/);
      if (!m) return;
      var ov = catOv[m[1]];
      if (!ov) return;
      var b = col.querySelector(".card-text b");
      if (b && ov.name !== undefined) b.textContent = ov.name;
      var cImg = col.querySelector(".card-img-top");
      if (cImg && ov.image) cImg.src = resolveSiteImg(ov.image);
      if (ov.hidden) col.classList.add("co-admin-hidden");
    });

    var firstCatCol = document.querySelector(".col-6.col-md-4");
    var catGridRow = firstCatCol ? firstCatCol.parentNode : null;
    if (catGridRow) {
      (cfg.customCategories || []).forEach(function (cc) {
        if ((catOv[cc.id] || {}).hidden) return;
        var col = document.createElement("div");
        col.className = "col-6 col-md-4 mb-3";
        var card = document.createElement("div");
        card.className = "card bg-dark w-100";
        var aImg = document.createElement("a");
        aImg.href = "products.html?cat=" + encodeURIComponent(cc.id);
        var im = document.createElement("img");
        im.className = "card-img-top";
        im.src = resolveSiteImg((catOv[cc.id] && catOv[cc.id].image) || cc.image || "../shared-images/latte.jpg");
        im.alt = (catOv[cc.id] && catOv[cc.id].name) || cc.name;
        aImg.appendChild(im);
        var cb = document.createElement("div");
        cb.className = "card-body";
        var aTxt = document.createElement("a");
        aTxt.href = "products.html?cat=" + encodeURIComponent(cc.id);
        var p = document.createElement("p");
        p.className = "card-text text-white";
        var b = document.createElement("b");
        b.textContent = (catOv[cc.id] && catOv[cc.id].name) || cc.name;
        p.appendChild(b);
        aTxt.appendChild(p);
        cb.appendChild(aTxt);
        card.appendChild(aImg);
        card.appendChild(cb);
        col.appendChild(card);
        catGridRow.appendChild(col);
      });
    }

    if (!isProducts && global.AUGUST_BASE_SNAPSHOT) {
      var snap = global.AUGUST_BASE_SNAPSHOT;
      var sugCards = document.querySelectorAll(".col-12.col-sm-6");
      var visibleSugCount = 0;
      sugCards.forEach(function (col) {
        var nameP = col.querySelector(".card-text");
        var descSmall = col.querySelector(".text-white-50 small");
        var priceB = col.querySelector(".col-8 b");
        var priceUnit = col.querySelector(".col-8 small");
        var imgEl = col.querySelector(".card-img-top");
        var cardEl = col.querySelector(".card");
        if (!nameP) return;

        var coId = col.getAttribute("data-co-id");
        var match = (coId && snap.byId[coId]) || snap.byName[normKey(nameP.textContent)];
        if (!match) {
          visibleSugCount++;
          return;
        }
        if (match.hidden) {
          col.classList.add("co-admin-hidden");
          return;
        }
        visibleSugCount++;
        col.setAttribute("data-co-id", match.id);
        nameP.textContent = match.name;
        if (descSmall) descSmall.textContent = match.description || "";
        if (priceB) priceB.textContent = match.price;
        if (priceUnit && info.currency) priceUnit.textContent = " " + info.currency;
        if (imgEl && match.image) imgEl.src = resolveSiteImg(match.image);
        if (match.available === false && cardEl) {
          col.setAttribute("data-co-unavailable", "true");
          applyUnavailableStamp(cardEl, true, false, false);
        }
      });

      var sugWrap = document.querySelector(".bg-suggestion");
      if (sugWrap && sugCards.length > 0 && visibleSugCount === 0) {
        sugWrap.classList.add("co-admin-hidden");
      }
    }
  }

  function applyNayaDom() {
    var info = cfg.info || {};
    var sloganP = document.querySelector(".bg-slogan p");
    if (sloganP && info.slogan !== undefined) sloganP.textContent = info.slogan;

    var navTitle = document.querySelector("nav .text-title");
    if (info.name) {
      if (navTitle) {
        if (location.pathname.indexOf("basket.html") !== -1) {
          navTitle.textContent = "سبد خرید - " + info.name;
          document.title = "سبد خرید | " + info.name;
        } else if (location.pathname.indexOf("orders.html") !== -1) {
          navTitle.textContent = "سفارش ها - " + info.name;
          document.title = "سفارش ها | " + info.name;
        } else if (location.pathname.indexOf("products.html") === -1) {
          navTitle.textContent = info.name;
          document.title = info.name;
        }
      }
    }

    var about = document.getElementById("aboutUs");
    if (about) {
      var bEl = about.querySelector("b.text-title");
      if (bEl && info.name) bEl.textContent = info.name;
      var ps = about.querySelectorAll(".col-12 > p.text-title");
      if (ps[0] && info.tagline !== undefined) ps[0].textContent = info.tagline;
      if (ps[2] && info.hours !== undefined) ps[2].textContent = info.hours;
      if (ps[3] && info.address !== undefined) ps[3].textContent = info.address;
      var phoneLink = about.querySelector(".bg-footer-dark a");
      if (phoneLink && info.phone !== undefined) {
        var digits = store.normalizeDigits(info.phone).replace(/\D/g, "");
        phoneLink.href = digits.length >= 6 ? "tel:" + digits : "javascript:void(0)";
        phoneLink.innerHTML = "";
        phoneLink.appendChild(document.createTextNode(" "));
        var pb = document.createElement("b");
        pb.textContent = info.phone;
        phoneLink.appendChild(pb);
        phoneLink.appendChild(document.createTextNode(" "));
        var pi = document.createElement("i");
        pi.className = "fa fa-phone fa-flip-horizontal text-success mt-2";
        phoneLink.appendChild(pi);
      }
    }

    var catOv = cfg.categoryOverrides || {};
    document.querySelectorAll(".col-6.col-md-4").forEach(function (col) {
      var a = col.querySelector("a[href^='products.html?cat=']");
      if (!a) return;
      var m = (a.getAttribute("href") || "").match(/cat=([^&]+)/);
      if (!m) return;
      var ov = catOv[m[1]];
      if (!ov) return;
      var b = col.querySelector(".card-text b");
      if (b && ov.name !== undefined) b.textContent = ov.name;
      var cImg = col.querySelector(".card-img-top");
      if (cImg && ov.image) cImg.src = resolveSiteImg(ov.image);
      if (ov.hidden) col.classList.add("co-admin-hidden");
    });

    var firstNayaCat = document.querySelector(".col-6.col-md-4");
    var nayaCatRow = firstNayaCat ? firstNayaCat.parentNode : null;
    if (nayaCatRow) {
      (cfg.customCategories || []).forEach(function (cc) {
        if ((catOv[cc.id] || {}).hidden) return;
        var col = document.createElement("div");
        col.className = "col-6 col-md-4 mb-3";
        var card = document.createElement("div");
        card.className = "card bg-category w-100";
        var aImg = document.createElement("a");
        aImg.href = "products.html?cat=" + encodeURIComponent(cc.id);
        var im = document.createElement("img");
        im.className = "card-img-top";
        im.src = resolveSiteImg((catOv[cc.id] && catOv[cc.id].image) || cc.image || "../shared-images/latte.jpg");
        im.alt = (catOv[cc.id] && catOv[cc.id].name) || cc.name;
        aImg.appendChild(im);
        var cb = document.createElement("div");
        cb.className = "card-body";
        var aTxt = document.createElement("a");
        aTxt.href = "products.html?cat=" + encodeURIComponent(cc.id);
        var p = document.createElement("p");
        p.className = "card-text";
        var b = document.createElement("b");
        b.className = "text-category";
        b.textContent = (catOv[cc.id] && catOv[cc.id].name) || cc.name;
        p.appendChild(b);
        aTxt.appendChild(p);
        cb.appendChild(aTxt);
        card.appendChild(aImg);
        card.appendChild(cb);
        col.appendChild(card);
        nayaCatRow.appendChild(col);
      });
    }

    var snap = global.NAYA_BASE_SNAPSHOT || {};
    var featPids = document.querySelectorAll("[data-pid]");
    var visibleFeatured = 0;
    featPids.forEach(function (wrap) {
      var pid = String(wrap.getAttribute("data-pid"));
      var item = snap[pid];
      if (!item) return;
      var cardCol = wrap.closest(".col-12.col-sm-6") || wrap.closest(".card");
      var card = wrap.closest(".card") || cardCol;
      if (!cardCol) return;

      if (item.hidden) {
        cardCol.classList.add("co-admin-hidden");
        return;
      }
      visibleFeatured++;
      var nameP = cardCol.querySelector(".text-product-name");
      var descSmall = cardCol.querySelector(".text-product-description small, .text-product-description");
      var priceB = cardCol.querySelector(".text-product-price b");
      var priceUnit = cardCol.querySelector(".text-product-price small");
      var imgEl = cardCol.querySelector(".card-img-top");

      if (nameP) nameP.textContent = item.name;
      if (descSmall) descSmall.textContent = item.description || "";
      if (priceB) priceB.textContent = store.formatPrice(item.price);
      if (priceUnit && info.currency) priceUnit.textContent = " " + info.currency;
      if (imgEl && item.image) imgEl.src = resolveSiteImg(item.image);
      if (item.available === false) {
        wrap.classList.add("co-admin-hidden");
        applyUnavailableStamp(card, true, false, false);
      }
    });

    if (location.pathname.indexOf("products.html") === -1) {
      var nayaSug = document.querySelector(".bg-suggestion");
      if (nayaSug && featPids.length > 0 && visibleFeatured === 0) {
        nayaSug.classList.add("co-admin-hidden");
      }
    }
  }

  function applyFlorenceDom() {
    var info = cfg.info || {};
    var curText = " " + (info.currency || "تومان");
    var h2 = document.querySelector("h2");
    if (h2 && info.name) {
      h2.textContent = info.name;
      document.title = info.name;
    }
    var notice = document.getElementById("textslogan");
    if (notice) {
      var msg = info.bannerText !== undefined && cleanText(info.bannerText) ? info.bannerText : info.noticeText;
      if (msg !== undefined) notice.textContent = msg;
      if (info.showNotice === false || info.showBanner === false) notice.classList.add("co-admin-hidden");
    }

    var catOv = cfg.categoryOverrides || {};
    var secByFilter = {};
    document.querySelectorAll(".work-one[data-filter]").forEach(function (sec) {
      var df = String(sec.getAttribute("data-filter"));
      secByFilter[df] = sec;
      var cov = catOv[df];
      if (!cov) return;
      var p = sec.querySelector(".hrtext p");
      if (p && cov.name !== undefined) {
        var existingImg = p.querySelector("img");
        p.textContent = cov.name.split("|")[0].trim() + " ";
        if (existingImg) p.appendChild(existingImg);
      }
      if (cov.hidden) sec.classList.add("co-admin-hidden");
    });

    var filterBar = document.getElementById("filter");
    document.querySelectorAll("#filter .category_a[data-filter]").forEach(function (pill) {
      var df = String(pill.getAttribute("data-filter"));
      var cov = catOv[df];
      if (!cov) return;
      var spans = pill.querySelectorAll("span");
      if (spans.length && cov.name !== undefined) spans[spans.length - 1].textContent = cov.name.split("|")[0].trim();
      var pImg = pill.querySelector("img");
      if (pImg && cov.image) pImg.src = resolveSiteImg(cov.image);
      if (cov.hidden) pill.classList.add("co-admin-hidden");
    });

    // Subcategory pills inside work-one blocks
    document.querySelectorAll(".work-one .scrollmenu .category_a[data-filter]").forEach(function (pill) {
      var df = String(pill.getAttribute("data-filter"));
      var cov = catOv[df];
      if (!cov) return;
      var spans = pill.querySelectorAll("span");
      if (spans.length && cov.name !== undefined) spans[spans.length - 1].textContent = cov.name.split("|")[0].trim();
      if (cov.hidden) pill.classList.add("co-admin-hidden");
    });

    // Custom categories for Florence
    var sectionsHost = document.querySelector(".card > .card-body");
    (cfg.customCategories || []).forEach(function (cc) {
      var cov = catOv[cc.id] || {};
      if (cov.hidden) return;
      var cLabel = (cov.name !== undefined ? cov.name : cc.name).split("|")[0].trim();
      var cImg = cov.image || cc.image || "../shared-images/latte.jpg";

      if (filterBar) {
        var a = document.createElement("a");
        a.className = "category_a catitemanim darklighttext";
        a.setAttribute("data-filter", cc.id);
        a.href = "javascript:;";
        var im = document.createElement("img");
        im.src = resolveSiteImg(cImg);
        im.alt = cLabel;
        im.style.width = "35px";
        im.style.display = "block";
        im.style.borderRadius = "8px";
        var sp = document.createElement("span");
        sp.style.fontSize = "11px";
        sp.style.fontWeight = "bold";
        sp.style.display = "block";
        sp.textContent = cLabel;
        a.appendChild(im);
        a.appendChild(sp);
        filterBar.appendChild(a);
      }

      if (sectionsHost) {
        var sec = document.createElement("div");
        sec.className = "work-one col-12 list";
        sec.setAttribute("data-filter", cc.id);

        var hrt = document.createElement("div");
        hrt.className = "hrtext";
        hrt.style.marginTop = "2px";
        hrt.style.marginBottom = "2px";
        var hr1 = document.createElement("div");
        hr1.className = "headerhr";
        var p = document.createElement("p");
        p.className = "darklighttext";
        p.textContent = cLabel;
        var hr2 = document.createElement("div");
        hr2.className = "headerhr";
        hrt.appendChild(hr1);
        hrt.appendChild(p);
        hrt.appendChild(hr2);

        var row = document.createElement("div");
        row.className = "row mb-2";

        sec.appendChild(hrt);
        sec.appendChild(row);
        sectionsHost.appendChild(sec);
        secByFilter[cc.id] = sec;
      }
    });

    var itemOv = cfg.itemOverrides || {};
    var allAnchors = Array.prototype.slice.call(document.querySelectorAll('[id^="anchor_"]'));
    allAnchors.forEach(function (cardCol) {
      var pid = cardCol.id.replace("anchor_", "");
      var id = "flr_" + pid;
      cardCol.setAttribute("data-co-id", id);

      var cardEl = cardCol.querySelector(".card.darklighttext");
      var hadLegacyUnavailable = Boolean(cardCol.querySelector("img[src*='unavailable.png']"));
      var ov = itemOv[id] || {};

      if (ov.categoryId && secByFilter[ov.categoryId]) {
        var targetRow = secByFilter[ov.categoryId].querySelector(".row.mb-2");
        if (targetRow && cardCol.parentNode !== targetRow) {
          targetRow.appendChild(cardCol);
        }
      }

      var pName = document.getElementById("pname_" + pid) || cardCol.querySelector("p");
      var dName = document.getElementById("dname_" + pid);
      var bEl = cardCol.querySelector("f.darklighttext b");
      var smEl = cardCol.querySelector("f.darklighttext small");
      var imgEl = cardCol.querySelector(".florence-prod-img, img");

      if (pName && ov.name !== undefined) pName.textContent = ov.name;
      if (ov.description !== undefined) {
        if (!dName && ov.description && pName && pName.parentNode) {
          dName = document.createElement("p");
          dName.id = "dname_" + pid;
          pName.parentNode.appendChild(dName);
        }
        if (dName) dName.textContent = ov.description;
      }
      if (bEl && ov.price !== undefined) bEl.textContent = store.formatPrice(ov.price);
      if (smEl && info.currency) smEl.textContent = curText;
      if (imgEl && ov.image) imgEl.src = resolveSiteImg(ov.image);
      if (ov.hidden) cardCol.classList.add("co-admin-hidden");

      var isAvail = ov.available !== undefined ? Boolean(ov.available) : !hadLegacyUnavailable;
      if (cardEl) {
        applyUnavailableStamp(cardEl, !isAvail, false, true);
      }
      if (!isAvail) cardCol.setAttribute("data-co-unavailable", "true");
      else cardCol.removeAttribute("data-co-unavailable");
    });

    (cfg.customItems || []).forEach(function (ci) {
      if (ci.hidden) return;
      var sec = secByFilter[ci.categoryId] || document.querySelector('.work-one[data-filter="' + ci.categoryId + '"]') || document.querySelector(".work-one[data-filter]");
      if (!sec) return;
      var row = sec.querySelector(".row.mb-2");
      if (!row) return;
      sec.classList.remove("co-admin-hidden");

      var pid = String(ci.id).replace(/[^a-zA-Z0-9_-]/g, "_");
      var col = document.createElement("div");
      col.className = "col-md-6";
      col.id = "anchor_" + pid;
      col.setAttribute("data-co-id", ci.id);

      var card = document.createElement("div");
      card.className = "card d-flex flex-row mb-2 darklighttext";
      card.dir = "rtl";

      var imgWrap = document.createElement("div");
      imgWrap.className = "d-flex fdfdf";
      var im = document.createElement("img");
      im.className = "florence-prod-img";
      im.alt = ci.name;
      im.src = resolveSiteImg(ci.image);
      im.loading = "lazy";
      imgWrap.appendChild(im);

      var body = document.createElement("div");
      body.className = "d-flex row card-body justify-content-between min-width-zero align-items-lg-center";
      var topDiv = document.createElement("div");
      topDiv.className = "col-md-12";
      topDiv.style.textAlign = "right";
      var pN = document.createElement("p");
      pN.id = "pname_" + pid;
      pN.textContent = ci.name;
      topDiv.appendChild(pN);
      if (ci.description) {
        var pD = document.createElement("p");
        pD.id = "dname_" + pid;
        pD.textContent = ci.description;
        topDiv.appendChild(pD);
      }

      var footCol = document.createElement("div");
      footCol.className = "col-12";
      var fEl = document.createElement("f");
      fEl.className = "darklighttext";
      var bP = document.createElement("b");
      bP.textContent = store.formatPrice(ci.price);
      var sm = document.createElement("small");
      sm.textContent = curText;
      fEl.appendChild(bP);
      fEl.appendChild(sm);
      footCol.appendChild(fEl);

      body.appendChild(topDiv);
      body.appendChild(footCol);
      card.appendChild(imgWrap);
      card.appendChild(body);
      col.appendChild(card);

      var childDiv = document.createElement("div");
      childDiv.className = "anchorchild";
      col.appendChild(childDiv);

      row.insertBefore(col, row.firstChild);

      if (ci.available === false) {
        col.setAttribute("data-co-unavailable", "true");
        applyUnavailableStamp(card, true, false, true);
      }
    });
  }

  function buildBriocheVariantsDom(variants, adminId, prodName, currencyLabel) {
    var accBody = document.createElement("div");
    accBody.className = "accordion-body";
    accBody.style.direction = "ltr";
    accBody.style.padding = "0px";
    accBody.style.marginTop = "5px";
    accBody.style.color = "var(--primary-forecolor)";

    variants.forEach(function (v, vi) {
      if (vi > 0) {
        var hr = document.createElement("hr");
        hr.style.marginTop = "1px";
        hr.style.marginBottom = "4px";
        accBody.appendChild(hr);
      }
      var sr = document.createElement("div");
      sr.className = "subitem_row mb-0";
      sr.setAttribute("data-admin-var-id", adminId + "_v" + vi);
      sr.style.display = "flex";
      sr.style.justifyContent = "space-between";
      sr.style.flexDirection = "row-reverse";

      var d0 = document.createElement("div");
      d0.className = "subitem_img";
      var d1 = document.createElement("div");
      d1.style.direction = "rtl";
      d1.style.fontWeight = "bold";
      d1.style.textAlign = "right";
      d1.textContent = v.label;
      var d2 = document.createElement("div");
      d2.style.direction = "rtl";
      d2.style.textAlign = "right";
      var sp = document.createElement("span");
      var b = document.createElement("b");
      b.style.fontFamily = "estedad-semibold";
      b.textContent = store.formatPrice(v.price);
      var sm = document.createElement("small");
      sm.textContent = " " + currencyLabel;
      sp.appendChild(b);
      sp.appendChild(sm);
      d2.appendChild(sp);

      sr.appendChild(d0);
      sr.appendChild(d1);
      sr.appendChild(d2);
      accBody.appendChild(sr);
    });
    return accBody;
  }

  function applyBriocheDom() {
    var info = cfg.info || {};
    var curLabel = info.currency || "تومان";

    if (info.name) {
      document.title = info.name;
      var hSpan = document.querySelector(".md-header-right > span");
      if (hSpan) hSpan.textContent = info.name;
      var aboutTitle = document.querySelector(".md-menu-header-title");
      if (aboutTitle) aboutTitle.textContent = info.name;
      var copyH4 = document.querySelector(".copyright-text h4");
      if (copyH4) copyH4.textContent = info.name;
      var survLbl = document.getElementById("briocheSurveyLabel");
      if (survLbl) survLbl.textContent = "نظرسنجی " + info.name;
    }

    var sloganEl = document.querySelector(".md-menu-header-slogan");
    if (sloganEl && info.slogan !== undefined) sloganEl.textContent = info.slogan;

    var logoWrap = document.querySelector(".md-menu-header-logo");
    if (logoWrap) {
      if (info.logoImage) {
        logoWrap.innerHTML = "";
        var lim = document.createElement("img");
        lim.src = resolveSiteImg(info.logoImage);
        lim.alt = info.name || "لوگو کافه";
        logoWrap.appendChild(lim);
      } else if (info.logoText !== undefined && cleanText(info.logoText)) {
        var mono = logoWrap.querySelector(".md-logo-monogram");
        if (mono) mono.textContent = cleanText(info.logoText);
      }
    }

    var addrEl = document.querySelector(".loc-address");
    if (addrEl && info.address !== undefined) addrEl.textContent = info.address;
    var phoneSpan = document.querySelector(".loc-phone-trigger span");
    if (phoneSpan && info.phone !== undefined) phoneSpan.textContent = info.phone;
    global.BRIOCHE_ADMIN_INFO = { name: info.name, address: info.address, phone: info.phone };

    var catOv = cfg.categoryOverrides || {};
    var hiddenCats = {};
    document.querySelectorAll(".catlist_main a[data-cat-filter]").forEach(function (a) {
      var cid = String(a.getAttribute("data-cat-filter"));
      var cov = catOv[cid];
      if (!cov) return;
      var h3 = a.querySelector("h3");
      if (h3 && cov.name !== undefined) h3.textContent = cov.name;
      var subB = a.querySelector(".categories-item-text b");
      if (subB && cov.subtitle !== undefined) subB.textContent = cov.subtitle;
      var cImg = a.querySelector(".categories-icon img");
      if (cImg && cov.image) cImg.src = resolveSiteImg(cov.image);
      if (cov.hidden) {
        hiddenCats[cid] = true;
        a.classList.add("co-admin-hidden");
      }
    });

    // About page category tiles
    document.querySelectorAll(".cat-grid .cat-tile[data-cat-id], .cat-grid .cat-tile").forEach(function (tile) {
      var oc = tile.getAttribute("onclick") || "";
      var cid = tile.getAttribute("data-cat-id") || (oc.match(/cat=(\d+)/) ? oc.match(/cat=(\d+)/)[1] : "");
      if (!cid) return;
      var cov = catOv[cid];
      if (!cov) return;
      var nmFa = tile.querySelector(".cat-name-fa");
      if (nmFa && cov.name !== undefined) nmFa.textContent = cov.name;
      var nmEn = tile.querySelector(".cat-name-en");
      if (nmEn && cov.subtitle !== undefined) nmEn.textContent = cov.subtitle;
      var tImg = tile.querySelector(".cat-icon-wrap img");
      if (tImg && cov.image) tImg.src = resolveSiteImg(cov.image);
      if (cov.hidden) tile.classList.add("co-admin-hidden");
    });

    // Inject custom categories into index.html .catlist_main and about.html .cat-grid
    var catlistMain = document.querySelector(".catlist_main");
    var aboutCatGrid = document.querySelector(".cat-grid");
    (cfg.customCategories || []).forEach(function (cc, idx) {
      var cov = catOv[cc.id] || {};
      if (cov.hidden) {
        hiddenCats[cc.id] = true;
        return;
      }
      var cName = cov.name !== undefined ? cov.name : cc.name;
      var cSub = cov.subtitle !== undefined ? cov.subtitle : (cc.subtitle || "");
      var cImg = resolveSiteImg(cov.image || cc.image || "../shared-images/latte.jpg");

      if (catlistMain) {
        var a = document.createElement("a");
        a.href = "#cat-" + cc.id;
        a.setAttribute("data-cat-filter", cc.id);
        var boxItem = document.createElement("div");
        boxItem.className = "categories-boxitem categories-item categories-item1";
        boxItem.style.cssText = "color:var(--primary-forecolor); padding: 5px;text-align: center;border-radius:15px";
        var cIcon = document.createElement("div");
        cIcon.className = "categories-icon";
        var cIconInner = document.createElement("div");
        cIconInner.className = "icon";
        var cim = document.createElement("img");
        cim.decoding = "async";
        cim.loading = "lazy";
        cim.src = cImg;
        cim.alt = cName;
        cim.style.cssText = "border-radius:10px;object-fit:cover;";
        cIconInner.appendChild(cim);
        cIcon.appendChild(cIconInner);
        var cText = document.createElement("div");
        cText.className = "categories-item-text mt-2";
        var ch3 = document.createElement("h3");
        ch3.style.cssText = "margin-bottom:-7px;font-family:'estedad-verybold'";
        ch3.textContent = cName;
        var cb = document.createElement("b");
        cb.style.fontSize = "8px";
        cb.textContent = cSub;
        cText.appendChild(ch3);
        cText.appendChild(cb);
        boxItem.appendChild(cIcon);
        boxItem.appendChild(cText);
        a.appendChild(boxItem);
        catlistMain.appendChild(a);
      }

      if (aboutCatGrid) {
        var tile = document.createElement("div");
        tile.className = "cat-tile";
        tile.style.setProperty("--cat-index", String(13 + idx));
        tile.setAttribute("data-cat-id", cc.id);
        tile.onclick = function () {
          global.location.href = "index.html?cat=" + encodeURIComponent(cc.id);
        };
        var iw = document.createElement("div");
        iw.className = "cat-icon-wrap";
        var im = document.createElement("img");
        im.src = cImg;
        im.alt = cName;
        iw.appendChild(im);
        var txt = document.createElement("div");
        txt.className = "cat-text";
        var sfa = document.createElement("span");
        sfa.className = "cat-name-fa";
        sfa.textContent = cName;
        var sen = document.createElement("span");
        sen.className = "cat-name-en";
        sen.textContent = cSub;
        txt.appendChild(sfa);
        txt.appendChild(sen);
        tile.appendChild(iw);
        tile.appendChild(txt);
        aboutCatGrid.appendChild(tile);
      }
    });

    var itemOv = cfg.itemOverrides || {};
    var cols = document.querySelectorAll(".section_products .col-lg-4.col-md-6[data-cat]");
    cols.forEach(function (col) {
      var origCat = String(col.getAttribute("data-cat"));
      var orderIdx = String(col.getAttribute("data-order") || "0");
      var id = "br_" + orderIdx;
      col.setAttribute("data-admin-id", id);

      var ov = itemOv[id];
      var effCat = (ov && ov.categoryId) ? String(ov.categoryId) : origCat;
      if (ov && ov.categoryId) col.setAttribute("data-cat", effCat);

      if (hiddenCats[effCat] || (ov && ov.hidden)) {
        col.classList.add("co-admin-hidden");
        return;
      }

      var subRows = col.querySelectorAll(".subitem_row");
      for (var j = 0; j < subRows.length; j++) {
        subRows[j].setAttribute("data-admin-var-id", id + "_v" + j);
      }

      if (!ov) return;

      var titleLink = col.querySelector(".featured-item-text h3 a");
      var descEl = col.querySelector(".text-item-center-item");
      var imgEl = col.querySelector(".featured-item-img img");
      var fiEl = col.querySelector(".featured-item");

      if (titleLink && ov.name !== undefined) titleLink.textContent = ov.name;
      if (descEl && ov.description !== undefined) descEl.textContent = ov.description;
      if (imgEl && ov.image) imgEl.src = resolveSiteImg(ov.image);

      if (Array.isArray(ov.variants) && ov.variants.length > 0) {
        var minP = Infinity;
        ov.variants.forEach(function (vd) {
          minP = Math.min(minP, store.parsePrice(vd.price));
        });
        if (subRows.length === ov.variants.length) {
          for (var k = 0; k < subRows.length; k++) {
            var vData = ov.variants[k];
            var parts = subRows[k].children;
            if (parts[1] && vData.label !== undefined) parts[1].textContent = vData.label;
            var bEl = parts[2] ? parts[2].querySelector("b") : null;
            var vp = store.parsePrice(vData.price);
            if (bEl) bEl.textContent = store.formatPrice(vp);
          }
        } else {
          var accWrap = col.querySelector(".accordion-body");
          var rebuilt = buildBriocheVariantsDom(ov.variants, id, titleLink ? titleLink.textContent : "", curLabel);
          if (accWrap && accWrap.parentNode) {
            accWrap.parentNode.replaceChild(rebuilt, accWrap);
          } else {
            var cBox = col.querySelector(".text-item-center-item-box");
            if (cBox) cBox.appendChild(rebuilt);
            var singleSub = col.querySelector(".text-item-subitem");
            if (singleSub) singleSub.style.display = "none";
          }
        }
        if (isFinite(minP)) col.setAttribute("data-min-price", String(minP));
      } else if (ov.price !== undefined) {
        var pH3 = col.querySelector(".text-item-subitem .right h3");
        var np = store.parsePrice(ov.price);
        if (pH3) {
          pH3.innerHTML = "";
          pH3.appendChild(document.createTextNode(store.formatPrice(np) + " "));
          var sp = document.createElement("span");
          sp.style.fontFamily = "'estedad-verybold'";
          sp.textContent = curLabel;
          pH3.appendChild(sp);
        } else if (subRows.length > 0) {
          // Was variant item converted to single price
          var acc = col.querySelector(".accordion");
          if (acc) acc.style.display = "none";
          var rBox = col.querySelector(".text-item-subitem .right");
          if (rBox) {
            rBox.innerHTML = "";
            var nh3 = document.createElement("h3");
            nh3.textContent = store.formatPrice(np) + " " + curLabel;
            rBox.appendChild(nh3);
          }
        }
        col.setAttribute("data-min-price", String(np));
      }

      if (ov.available === false && fiEl) {
        col.setAttribute("data-co-unavailable", "true");
        applyUnavailableStamp(fiEl, true, false, false);
      }
    });

    var gridRow = document.querySelector(".section_products .row");
    var emptyState = document.getElementById("briocheEmptyState");
    if (gridRow) {
      (cfg.customItems || []).forEach(function (ci, idx) {
        if (ci.hidden || hiddenCats[ci.categoryId]) return;
        var col = document.createElement("div");
        col.className = "col-lg-4 col-md-6";
        col.setAttribute("data-cat", String(ci.categoryId));
        col.setAttribute("data-order", String(-100 - idx));
        col.setAttribute("data-admin-id", ci.id);
        var hasVars = Array.isArray(ci.variants) && ci.variants.length > 0;
        var minPrice = hasVars
          ? Math.min.apply(null, ci.variants.map(function (v) { return store.parsePrice(v.price); }))
          : store.parsePrice(ci.price);
        col.setAttribute("data-min-price", String(minPrice));

        var fi = document.createElement("div");
        fi.className = "featured-item";
        fi.style.display = "flex";
        fi.style.minHeight = "150px";
        var inner = document.createElement("div");
        inner.style.backgroundColor = "var(--primary-backcolor)";
        inner.style.width = "100%";

        var imgBox = document.createElement("div");
        imgBox.className = "featured-item-img is-loaded";
        var im = document.createElement("img");
        im.src = resolveSiteImg(ci.image);
        im.alt = ci.name;
        im.loading = "lazy";
        imgBox.appendChild(im);
        inner.appendChild(imgBox);

        var txtBox = document.createElement("div");
        txtBox.className = "featured-item-text featured-item-text-haveimage";
        txtBox.style.direction = "rtl";

        var tItem = document.createElement("div");
        tItem.className = "text-item";
        var leftDiv = document.createElement("div");
        leftDiv.className = "left";
        var h3 = document.createElement("h3");
        var a = document.createElement("a");
        a.href = "javascript:void(0);";
        a.className = "brioche-prod-trigger";
        a.textContent = ci.name;
        h3.appendChild(a);
        leftDiv.appendChild(h3);
        tItem.appendChild(leftDiv);
        txtBox.appendChild(tItem);

        var centerBox = document.createElement("div");
        centerBox.className = "text-item-center-item-box";
        var cDesc = document.createElement("div");
        cDesc.className = "text-item-center-item";
        cDesc.textContent = ci.description || "";
        centerBox.appendChild(cDesc);

        if (hasVars) {
          centerBox.appendChild(buildBriocheVariantsDom(ci.variants, ci.id, ci.name, curLabel));
        } else {
          var subRow = document.createElement("div");
          subRow.className = "text-item text-item-subitem";
          var rDiv = document.createElement("div");
          rDiv.className = "right";
          var ph3 = document.createElement("h3");
          ph3.innerHTML = store.formatPrice(ci.price) + " <span>" + curLabel + "</span>";
          rDiv.appendChild(ph3);
          var lDiv = document.createElement("div");
          lDiv.className = "left left1";
          var btnBox = document.createElement("div");
          btnBox.className = "featured-item-btn";
          lDiv.appendChild(btnBox);
          subRow.appendChild(rDiv);
          subRow.appendChild(lDiv);
          centerBox.appendChild(subRow);
        }

        txtBox.appendChild(centerBox);
        inner.appendChild(txtBox);
        fi.appendChild(inner);
        col.appendChild(fi);

        if (ci.available === false) {
          col.setAttribute("data-co-unavailable", "true");
          applyUnavailableStamp(fi, true, false, false);
        }

        if (emptyState && emptyState.parentNode === gridRow) {
          gridRow.insertBefore(col, emptyState);
        } else {
          gridRow.insertBefore(col, gridRow.firstChild);
        }
      });
    }
  }

  function applyDomOverrides() {
    injectRuntimeStyles();
    applyAppearanceVars();
    if (cfg.ordering && cfg.ordering.enabled === false) {
      document.body.classList.add("co-ordering-disabled");
      global.CAFE_ADMIN_ORDERING_DISABLED = true;
    }

    renderAnnouncementBanner();

    if (siteId === "ansoo") applyAnsooDom();
    else if (siteId === "august") applyAugustDom();
    else if (siteId === "naya") applyNayaDom();
    else if (siteId === "florence") applyFlorenceDom();
    else if (siteId === "brioche") applyBriocheDom();
  }

  global.CAFE_ADMIN_RUNTIME = {
    applyStamp: applyUnavailableStamp,
    getConfig: function () { return cfg; },
    getLiveInfo: function () { return cfg.info || {}; },
  };

  injectRuntimeStyles();
  applyAppearanceVars();
  if (siteId === "template") mutateTemplateData();
  else if (siteId === "august") mutateAugustData();
  else if (siteId === "naya") mutateNayaData();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applyDomOverrides);
  } else {
    applyDomOverrides();
  }

  function checkAndReload() {
    var fresh = store.load(siteId);
    if ((fresh.updatedAt || null) !== initialUpdatedAt) {
      if (global.location) global.location.reload();
      return;
    }
    if (store.isServerMode && store.isServerMode() && typeof store.syncConfigFromServer === "function") {
      store.syncConfigFromServer(siteId).then(function (res) {
        if (res && res.config && (res.config.updatedAt || null) !== initialUpdatedAt) {
          if (global.location) global.location.reload();
        }
      });
    }
  }

  store.subscribe(siteId, function (_cfg, meta) {
    if (meta && (meta.type === "auth-expired" || meta.type === "hami-sync-result")) return;
    if (global.location) {
      global.location.reload();
    }
  });

  if (store.isServerMode && store.isServerMode()) {
    if (!global.__CAFE_SERVER_BOOT__ && typeof store.syncConfigFromServer === "function") {
      store.syncConfigFromServer(siteId).then(function (res) {
        if (res && res.config && (res.config.updatedAt || null) !== initialUpdatedAt) {
          if (global.location) global.location.reload();
        }
      });
    }
    if (typeof store.connectEvents === "function") {
      store.connectEvents(siteId, function (evt) {
        if (evt && evt.type === "config-updated") {
          checkAndReload();
        }
      });
    }
  }

  global.addEventListener("focus", checkAndReload);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) checkAndReload();
  });
})(window);

(function (global) {
  "use strict";

  var bus = global.CafeOrderBus || global.CafeKitchenBus;
  if (!bus) return;

  var cfg = global.CAFE_ORDER_CONFIG || {};
  var cafeId = String(cfg.cafeId || "template");
  var lang = cfg.lang === "en" ? "en" : "fa";
  var currency = cfg.currency || (lang === "en" ? "IRR" : "تومان");
  var cafeName = cfg.cafeName || (bus.CAFE_META[cafeId] ? bus.CAFE_META[cafeId].name : cafeId);
  var CART_KEY = "cafe_cart_" + cafeId + "_v1";
  var LAST_ORDER_KEY = "cafe_last_order_" + cafeId + "_v1";

  var COPY = {
    fa: {
      add: "+ افزودن",
      unavailable: "ناموجود",
      cartBtn: "سبد سفارش",
      trackBtn: "پیگیری سفارش",
      modalTitle: "ثبت سفارش و ارسال به سیستم کافی شاپ",
      tabCart: "سبد سفارش",
      tabOrders: "سفارش‌های من",
      emptyCart: "هنوز محصولی به سبد سفارش اضافه نکرده‌اید.",
      totalLabel: "جمع کل سفارش",
      orderTypeLabel: "نوع سفارش",
      typeDineIn: "سالن (میز)",
      typeTakeaway: "بیرون‌بر",
      typeDelivery: "ارسال با پیک",
      tableLabel: "شماره میز *",
      tablePlaceholder: "مثلاً میز ۴ یا بیرون‌بر",
      nameLabel: "نام مشتری (اختیاری)",
      namePlaceholder: "مثلاً علی",
      phoneLabel: "شماره موبایل (اختیاری - باشگاه مشتریان)",
      phonePlaceholder: "مثلاً 09123456789",
      addressLabel: "آدرس ارسال *",
      addressPlaceholder: "خیابان، کوچه، پلاک و واحد...",
      notesLabel: "توضیحات برای سیستم کافی شاپ (اختیاری)",
      notesPlaceholder: "مثلاً کم‌شکر، بدون یخ یا فوری",
      submitBtn: "ثبت سفارش و ارسال به سیستم کافی شاپ",
      errTable: "لطفاً شماره میز (یا بیرون‌بر) را وارد کنید.",
      errAddress: "لطفاً آدرس ارسال را وارد کنید.",
      errPhone: "برای ارسال با پیک، شماره موبایل را وارد کنید.",
      errEmpty: "سبد سفارش شما خالی است.",
      confirmedTitle: "سفارش شما ثبت و به سیستم کافی شاپ ارسال شد",
      orderCodeLabel: "کد سفارش:",
      emptyOrders: "هنوز سفارشی ثبت نکرده‌اید.",
      metaTable: "میز:",
      metaCustomer: "مشتری:",
      metaNotes: "توضیحات:",
      freeLabel: "رایگان",
      unitSuffix: currency,
      toastAdded: "به سبد سفارش اضافه شد",
      toastSent: "سفارش به سیستم کافی شاپ ارسال شد",
    },
    en: {
      add: "+ Add",
      unavailable: "Unavailable",
      cartBtn: "Order Cart",
      trackBtn: "Track Orders",
      modalTitle: "Order & Send to Coffee Shop System",
      tabCart: "Order Cart",
      tabOrders: "My Orders",
      emptyCart: "Your order cart is empty.",
      totalLabel: "Order Total",
      orderTypeLabel: "Order Type",
      typeDineIn: "Dine-in",
      typeTakeaway: "Takeaway",
      typeDelivery: "Delivery",
      tableLabel: "Table Number *",
      tablePlaceholder: "e.g. Table 4 or Takeaway",
      nameLabel: "Customer Name (optional)",
      namePlaceholder: "e.g. Sara",
      phoneLabel: "Mobile Phone (optional)",
      phonePlaceholder: "09123456789",
      addressLabel: "Delivery Address *",
      addressPlaceholder: "Street, building, unit...",
      notesLabel: "Notes for Coffee Shop System (optional)",
      notesPlaceholder: "e.g. No ice, less sugar",
      submitBtn: "Submit Order & Send to Coffee Shop System",
      errTable: "Please enter your table number (or Takeaway).",
      errAddress: "Please enter your delivery address.",
      errPhone: "Please enter a mobile phone for delivery.",
      errEmpty: "Your cart is empty.",
      confirmedTitle: "Order Sent to Coffee Shop System",
      orderCodeLabel: "Order Code:",
      emptyOrders: "No orders placed yet.",
      metaTable: "Table:",
      metaCustomer: "Customer:",
      metaNotes: "Notes:",
      freeLabel: "Free",
      unitSuffix: currency,
      toastAdded: "Added to order cart",
      toastSent: "Order sent to Coffee Shop System",
    },
  };

  var t = COPY[lang];
  var catalogById = {};
  var ui = {};
  var activeTab = "cart";
  var lastPlacedOrder = null;
  var pollTimer = null;
  var toastTimer = null;

  function syncLiveConfig() {
    if (global.CAFE_ORDER_CONFIG) {
      if (global.CAFE_ORDER_CONFIG.cafeName) cafeName = global.CAFE_ORDER_CONFIG.cafeName;
      if (global.CAFE_ORDER_CONFIG.currency) {
        currency = global.CAFE_ORDER_CONFIG.currency;
        t.unitSuffix = currency;
      }
    }
    try {
      if (global.CafeAdminStore && typeof global.CafeAdminStore.load === "function") {
        var acfg = global.CafeAdminStore.load(cafeId);
        if (acfg && acfg.info) {
          var liveName = lang === "en" ? (acfg.info.enName || acfg.info.name) : acfg.info.name;
          if (liveName) cafeName = liveName;
          if (acfg.info.currency && lang !== "en") {
            currency = acfg.info.currency;
            t.unitSuffix = currency;
          }
        }
      }
    } catch (e) {
      // ignore
    }
    if (ui.titleEl) {
      ui.titleEl.textContent = t.modalTitle + " — " + cafeName;
    }
  }

  function applyThemeVars() {
    var theme = (global.CAFE_ORDER_CONFIG && global.CAFE_ORDER_CONFIG.theme) || cfg.theme || {};
    var rootStyle = document.documentElement.style;
    var map = {
      accent: "--co-accent",
      accentText: "--co-accent-text",
      accentSoft: "--co-accent-soft",
      surface: "--co-surface",
      surfaceAlt: "--co-surface-alt",
      surfaceText: "--co-surface-text",
      muted: "--co-muted",
      border: "--co-border",
    };
    Object.keys(map).forEach(function (k) {
      if (theme[k]) {
        rootStyle.setProperty(map[k], theme[k]);
      }
    });
  }

  function safeGet(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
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

  function cleanText(str) {
    return String(str || "").replace(/\s+/g, " ").trim();
  }

  function extractCleanNodeText(node) {
    if (!node) return "";
    var clone = node.cloneNode(true);
    var junk = clone.querySelectorAll(".co-admin-unavail-badge, .co-stamp-overlay, .co-qty-box");
    for (var i = 0; i < junk.length; i++) {
      if (junk[i].parentNode) junk[i].parentNode.removeChild(junk[i]);
    }
    return cleanText(clone.textContent);
  }

  function normKey(str) {
    return cleanText(str)
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/ة/g, "ه")
      .replace(/[أإآ]/g, "ا")
      .toLowerCase();
  }

  function hashStr(str) {
    var s = String(str || "");
    var h = 5381;
    for (var i = 0; i < s.length; i++) {
      h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    }
    return h.toString(36);
  }

  function getCartMap() {
    var raw = safeGet(CART_KEY, {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }

  function saveCartMap(map) {
    safeSet(CART_KEY, map);
    syncAllUI();
  }

  function getCartItems() {
    var map = getCartMap();
    var list = [];
    Object.keys(map).forEach(function (id) {
      var entry = map[id];
      if (entry && entry.qty > 0) {
        var liveRec = catalogById[id];
        if (liveRec && liveRec.disabled) return;
        list.push({
          id: String(entry.id || id),
          name: liveRec ? liveRec.name : String(entry.name || ""),
          variant: liveRec ? liveRec.variant : String(entry.variant || ""),
          price: liveRec ? liveRec.price : bus.parsePrice(entry.price),
          qty: Math.max(1, parseInt(entry.qty, 10) || 1),
        });
      }
    });
    return list;
  }

  function getCartSummary() {
    var items = getCartItems();
    var count = 0;
    var total = 0;
    for (var i = 0; i < items.length; i++) {
      count += items[i].qty;
      total += items[i].price * items[i].qty;
    }
    return { count: count, total: total, items: items };
  }

  function setItemQty(itemId, qty, specFallback) {
    var id = String(itemId);
    var map = getCartMap();
    var info = catalogById[id] || map[id] || specFallback;

    if (qty <= 0 || !info || (info && info.disabled)) {
      delete map[id];
    } else {
      map[id] = {
        id: id,
        name: cleanText(info.name),
        variant: cleanText(info.variant || ""),
        price: bus.parsePrice(info.price),
        qty: parseInt(qty, 10) || 1,
      };
    }
    saveCartMap(map);
  }

  function incrementItem(itemId, specFallback) {
    var id = String(itemId);
    var rec = catalogById[id] || specFallback;
    if (rec && rec.disabled) return;
    var map = getCartMap();
    var cur = map[id] ? Number(map[id].qty) || 0 : 0;
    setItemQty(id, cur + 1, specFallback);
    if (cur === 0) {
      showToast(t.toastAdded);
    }
  }

  function decrementItem(itemId) {
    var id = String(itemId);
    var map = getCartMap();
    var cur = map[id] ? Number(map[id].qty) || 0 : 0;
    setItemQty(id, cur - 1);
  }

  function removeCartItem(itemId) {
    var id = String(itemId);
    var map = getCartMap();
    delete map[id];
    saveCartMap(map);
  }

  function clearCart() {
    saveCartMap({});
  }

  function showToast(msg) {
    ensureChrome();
    if (!ui.toast) return;
    ui.toast.textContent = msg;
    ui.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      ui.toast.classList.remove("is-visible");
    }, 2400);
  }

  function formatMoney(amount) {
    var num = bus.parsePrice(amount);
    if (num === 0) return t.freeLabel;
    return bus.formatPrice(num) + " " + t.unitSuffix;
  }

  function createControl(itemSpec, compact) {
    var id = String(itemSpec.id);
    var disabled = Boolean(itemSpec.disabled);
    var record = {
      id: id,
      name: cleanText(itemSpec.name),
      variant: cleanText(itemSpec.variant || ""),
      price: bus.parsePrice(itemSpec.price),
      disabled: disabled,
    };
    catalogById[id] = record;

    var box = document.createElement("div");
    box.className = "co-qty-box" + (compact ? " co-qty-box--compact" : "");
    box.setAttribute("data-co-id", id);

    box.addEventListener("click", function (e) {
      e.stopPropagation();
    });

    if (disabled) {
      var disBtn = document.createElement("button");
      disBtn.type = "button";
      disBtn.className = "co-add-btn";
      disBtn.disabled = true;
      disBtn.textContent = t.unavailable;
      box.appendChild(disBtn);
      return box;
    }

    var addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "co-add-btn";
    addBtn.textContent = t.add;
    addBtn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      incrementItem(id, record);
    });

    var stepper = document.createElement("div");
    stepper.className = "co-stepper";
    stepper.style.display = "none";

    var minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "co-step-btn co-step-btn--minus";
    minusBtn.setAttribute("aria-label", lang === "en" ? "Decrease" : "کاهش");
    minusBtn.textContent = "-";
    minusBtn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      decrementItem(id);
    });

    var qtyEl = document.createElement("span");
    qtyEl.className = "co-qty-num";
    qtyEl.textContent = "1";

    var plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "co-step-btn";
    plusBtn.setAttribute("aria-label", lang === "en" ? "Increase" : "افزایش");
    plusBtn.textContent = "+";
    plusBtn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      incrementItem(id, record);
    });

    stepper.appendChild(minusBtn);
    stepper.appendChild(qtyEl);
    stepper.appendChild(plusBtn);

    box.appendChild(addBtn);
    box.appendChild(stepper);

    syncSingleBox(box, getCartMap());
    return box;
  }

  function syncSingleBox(box, cartMap) {
    var id = box.getAttribute("data-co-id");
    if (!id) return;
    var entry = cartMap[id];
    var qty = entry ? Number(entry.qty) || 0 : 0;
    var addBtn = box.querySelector(".co-add-btn");
    var stepper = box.querySelector(".co-stepper");
    var qtyEl = box.querySelector(".co-qty-num");
    if (!addBtn || addBtn.disabled) return;

    if (qty > 0) {
      addBtn.style.display = "none";
      if (stepper) stepper.style.display = "inline-flex";
      if (qtyEl) qtyEl.textContent = String(qty);
    } else {
      addBtn.style.display = "inline-flex";
      if (stepper) stepper.style.display = "none";
      if (qtyEl) qtyEl.textContent = "1";
    }
  }

  function ensureChrome() {
    if (ui.ready) return;
    ui.ready = true;

    var dir = lang === "en" ? "ltr" : "rtl";

    // Floating Action Bar
    var bar = document.createElement("div");
    bar.className = "co-fab-bar";
    bar.setAttribute("dir", dir);

    var mainBtn = document.createElement("button");
    mainBtn.type = "button";
    mainBtn.className = "co-fab-main-btn";
    var mainLeft = document.createElement("span");
    mainLeft.style.display = "inline-flex";
    mainLeft.style.alignItems = "center";
    mainLeft.style.gap = "8px";

    var countBadge = document.createElement("span");
    countBadge.className = "co-fab-count-badge";
    countBadge.textContent = "0";
    var mainLabel = document.createElement("span");
    mainLabel.textContent = t.cartBtn;
    mainLeft.appendChild(countBadge);
    mainLeft.appendChild(mainLabel);

    var totalLabel = document.createElement("span");
    totalLabel.className = "co-fab-total";
    mainBtn.appendChild(mainLeft);
    mainBtn.appendChild(totalLabel);
    mainBtn.addEventListener("click", function () {
      openModal("cart");
    });

    var ordersBtn = document.createElement("button");
    ordersBtn.type = "button";
    ordersBtn.className = "co-fab-orders-btn";
    var ordersText = document.createElement("span");
    ordersText.textContent = t.trackBtn;
    var ordersBadge = document.createElement("span");
    ordersBadge.className = "co-fab-orders-badge";
    ordersBadge.style.display = "none";
    ordersBtn.appendChild(ordersText);
    ordersBtn.appendChild(ordersBadge);
    ordersBtn.addEventListener("click", function () {
      openModal("orders");
    });

    bar.appendChild(mainBtn);
    bar.appendChild(ordersBtn);
    document.body.appendChild(bar);

    // Order Modal Backdrop
    var backdrop = document.createElement("div");
    backdrop.className = "co-modal-backdrop";
    backdrop.setAttribute("dir", dir);
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");

    var modal = document.createElement("div");
    modal.className = "co-modal";

    var header = document.createElement("div");
    header.className = "co-modal-header";
    var titleEl = document.createElement("h3");
    titleEl.className = "co-modal-title";
    titleEl.textContent = t.modalTitle + " — " + cafeName;
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "co-modal-close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closeModal);
    header.appendChild(titleEl);
    header.appendChild(closeBtn);

    var tabs = document.createElement("div");
    tabs.className = "co-tabs";
    var tabCartBtn = document.createElement("button");
    tabCartBtn.type = "button";
    tabCartBtn.className = "co-tab-btn is-active";
    tabCartBtn.textContent = t.tabCart;
    tabCartBtn.addEventListener("click", function () {
      switchTab("cart");
    });

    var tabOrdersBtn = document.createElement("button");
    tabOrdersBtn.type = "button";
    tabOrdersBtn.className = "co-tab-btn";
    tabOrdersBtn.textContent = t.tabOrders;
    tabOrdersBtn.addEventListener("click", function () {
      switchTab("orders");
    });

    tabs.appendChild(tabCartBtn);
    tabs.appendChild(tabOrdersBtn);

    var body = document.createElement("div");
    body.className = "co-modal-body";

    // Cart View
    var cartPane = document.createElement("div");
    var confirmBanner = document.createElement("div");
    confirmBanner.className = "co-confirm-banner";
    cartPane.appendChild(confirmBanner);

    var cartEmpty = document.createElement("div");
    cartEmpty.className = "co-empty";
    cartEmpty.textContent = t.emptyCart;
    cartPane.appendChild(cartEmpty);

    var cartFilled = document.createElement("div");
    var cartList = document.createElement("div");
    cartList.className = "co-cart-list";
    cartFilled.appendChild(cartList);

    var feeBreakdown = document.createElement("div");
    feeBreakdown.className = "co-fee-breakdown";
    feeBreakdown.style.display = "none";
    cartFilled.appendChild(feeBreakdown);

    var summaryBox = document.createElement("div");
    summaryBox.className = "co-summary-box";
    var sumLeft = document.createElement("span");
    sumLeft.textContent = t.totalLabel;
    var sumRight = document.createElement("span");
    summaryBox.appendChild(sumLeft);
    summaryBox.appendChild(sumRight);
    cartFilled.appendChild(summaryBox);

    var form = document.createElement("form");
    form.className = "co-form-grid";
    form.noValidate = true;

    var selectedOrderType = "dine_in";
    var typeWrap = document.createElement("div");
    typeWrap.className = "co-field";
    var typeLbl = document.createElement("label");
    typeLbl.textContent = t.orderTypeLabel;
    var typePills = document.createElement("div");
    typePills.className = "co-type-pills";
    var typeButtons = {};
    [
      { id: "dine_in", label: t.typeDineIn },
      { id: "takeaway", label: t.typeTakeaway },
      { id: "delivery", label: t.typeDelivery },
    ].forEach(function (opt) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "co-type-pill" + (opt.id === selectedOrderType ? " is-active" : "");
      b.textContent = opt.label;
      b.addEventListener("click", function () {
        selectedOrderType = opt.id;
        Object.keys(typeButtons).forEach(function (k) {
          typeButtons[k].classList.toggle("is-active", k === selectedOrderType);
        });
        syncOrderTypeFields();
        renderCartTab();
      });
      typeButtons[opt.id] = b;
      typePills.appendChild(b);
    });
    typeWrap.appendChild(typeLbl);
    typeWrap.appendChild(typePills);

    function buildInputField(id, labelText, placeholder, required) {
      var wrap = document.createElement("div");
      wrap.className = "co-field";
      var lbl = document.createElement("label");
      lbl.setAttribute("for", id);
      lbl.textContent = labelText;
      var inp = document.createElement("input");
      inp.id = id;
      inp.type = "text";
      inp.className = "co-input";
      inp.placeholder = placeholder;
      if (required) inp.required = true;
      wrap.appendChild(lbl);
      wrap.appendChild(inp);
      return { wrap: wrap, input: inp };
    }

    var tableField = buildInputField("coTableInput", t.tableLabel, t.tablePlaceholder, true);
    var nameField = buildInputField("coNameInput", t.nameLabel, t.namePlaceholder, false);
    var phoneField = buildInputField("coPhoneInput", t.phoneLabel, t.phonePlaceholder, false);
    phoneField.input.dir = "ltr";
    phoneField.input.inputMode = "tel";
    var addressField = buildInputField("coAddressInput", t.addressLabel, t.addressPlaceholder, false);
    var notesField = buildInputField("coNotesInput", t.notesLabel, t.notesPlaceholder, false);

    function syncOrderTypeFields() {
      tableField.wrap.style.display = selectedOrderType === "dine_in" ? "block" : "none";
      addressField.wrap.style.display = selectedOrderType === "delivery" ? "block" : "none";
    }
    syncOrderTypeFields();

    var errBox = document.createElement("div");
    errBox.className = "co-form-error";

    var submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "co-submit-btn";
    submitBtn.textContent = t.submitBtn;

    form.appendChild(typeWrap);
    form.appendChild(tableField.wrap);
    form.appendChild(nameField.wrap);
    form.appendChild(phoneField.wrap);
    form.appendChild(addressField.wrap);
    form.appendChild(notesField.wrap);
    form.appendChild(errBox);
    form.appendChild(submitBtn);

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      errBox.style.display = "none";
      syncLiveConfig();

      var summary = getCartSummary();
      if (!summary.items.length) {
        errBox.textContent = t.errEmpty;
        errBox.style.display = "block";
        return;
      }

      var tableVal = cleanText(tableField.input.value);
      var phoneVal = cleanText(phoneField.input.value);
      var addrVal = cleanText(addressField.input.value);
      var hamiRules = bus.getHamiPublicRules ? bus.getHamiPublicRules(cafeId) : {};

      if (selectedOrderType === "dine_in" && !tableVal) {
        errBox.textContent = t.errTable;
        errBox.style.display = "block";
        tableField.input.focus();
        return;
      }
      if (selectedOrderType === "delivery") {
        if (!addrVal) {
          errBox.textContent = t.errAddress;
          errBox.style.display = "block";
          addressField.input.focus();
          return;
        }
        if (hamiRules.requirePhoneForDelivery !== false && !phoneVal) {
          errBox.textContent = t.errPhone;
          errBox.style.display = "block";
          phoneField.input.focus();
          return;
        }
      }

      var effectiveTable = selectedOrderType === "dine_in"
        ? tableVal
        : (selectedOrderType === "takeaway" ? (lang === "en" ? "Takeaway" : "بیرون‌بر") : (lang === "en" ? "Delivery" : "پیک"));

      var placed = bus.addOrder({
        cafeId: cafeId,
        cafeName: cafeName,
        currency: currency,
        orderType: selectedOrderType,
        tableNumber: effectiveTable,
        customerName: cleanText(nameField.input.value),
        customerPhone: phoneVal,
        deliveryAddress: addrVal,
        notes: cleanText(notesField.input.value),
        items: summary.items,
        source: "menu",
      });

      if (placed) {
        lastPlacedOrder = placed;
        safeSet(LAST_ORDER_KEY, { id: placed.id, code: placed.code });
        clearCart();
        form.reset();
        selectedOrderType = "dine_in";
        Object.keys(typeButtons).forEach(function (k) {
          typeButtons[k].classList.toggle("is-active", k === "dine_in");
        });
        syncOrderTypeFields();
        showToast(t.toastSent);
        renderModalContents();
      }
    });

    ui.feeBreakdown = feeBreakdown;
    ui.getOrderType = function () { return selectedOrderType; };

    cartFilled.appendChild(form);
    cartPane.appendChild(cartFilled);

    // Orders Tracker View
    var ordersPane = document.createElement("div");
    ordersPane.style.display = "none";

    var ordersEmpty = document.createElement("div");
    ordersEmpty.className = "co-empty";
    ordersEmpty.textContent = t.emptyOrders;
    ordersPane.appendChild(ordersEmpty);

    var ordersList = document.createElement("div");
    ordersList.className = "co-orders-list";
    ordersPane.appendChild(ordersList);

    body.appendChild(cartPane);
    body.appendChild(ordersPane);

    modal.appendChild(header);
    modal.appendChild(tabs);
    modal.appendChild(body);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    var toast = document.createElement("div");
    toast.className = "co-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);

    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeModal();
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && backdrop.classList.contains("is-open")) {
        closeModal();
      }
    });

    ui.bar = bar;
    ui.titleEl = titleEl;
    ui.mainBtn = mainBtn;
    ui.countBadge = countBadge;
    ui.totalLabel = totalLabel;
    ui.ordersBtn = ordersBtn;
    ui.ordersBadge = ordersBadge;
    ui.backdrop = backdrop;
    ui.tabCartBtn = tabCartBtn;
    ui.tabOrdersBtn = tabOrdersBtn;
    ui.cartPane = cartPane;
    ui.confirmBanner = confirmBanner;
    ui.cartEmpty = cartEmpty;
    ui.cartFilled = cartFilled;
    ui.cartList = cartList;
    ui.sumRight = sumRight;
    ui.errBox = errBox;
    ui.ordersPane = ordersPane;
    ui.ordersEmpty = ordersEmpty;
    ui.ordersList = ordersList;
    ui.toast = toast;
  }

  function switchTab(tab) {
    activeTab = tab === "orders" ? "orders" : "cart";
    if (!ui.ready) return;
    ui.tabCartBtn.classList.toggle("is-active", activeTab === "cart");
    ui.tabOrdersBtn.classList.toggle("is-active", activeTab === "orders");
    ui.cartPane.style.display = activeTab === "cart" ? "block" : "none";
    ui.ordersPane.style.display = activeTab === "orders" ? "block" : "none";
    renderModalContents();
  }

  function openModal(tab) {
    ensureChrome();
    syncLiveConfig();
    if (!tab && getCartSummary().count === 0 && bus.getOrders(cafeId).length > 0) {
      tab = "orders";
    }
    switchTab(tab || "cart");
    ui.backdrop.classList.add("is-open");
    clearInterval(pollTimer);
    if (bus.syncOrdersFromServer) bus.syncOrdersFromServer(cafeId, "customer").catch(function () {});
    pollTimer = setInterval(function () {
      if (activeTab === "orders" || lastPlacedOrder) {
        if (bus.syncOrdersFromServer) {
          bus.syncOrdersFromServer(cafeId, "customer").then(renderOrdersTab).catch(renderOrdersTab);
        } else {
          renderOrdersTab();
        }
      }
    }, 3000);
  }

  function closeModal() {
    if (!ui.ready) return;
    ui.backdrop.classList.remove("is-open");
    lastPlacedOrder = null;
    clearInterval(pollTimer);
    pollTimer = null;
  }

  function renderCartTab() {
    if (!ui.ready) return;
    var summary = getCartSummary();

    if (lastPlacedOrder) {
      ui.confirmBanner.style.display = "block";
      ui.confirmBanner.innerHTML = "";
      var ct = document.createElement("div");
      ct.className = "co-confirm-title";
      ct.textContent = "✓ " + t.confirmedTitle;
      var cm = document.createElement("div");
      cm.className = "co-confirm-meta";
      cm.textContent =
        t.orderCodeLabel +
        " #" +
        lastPlacedOrder.code +
        "  •  " +
        t.metaTable +
        " " +
        lastPlacedOrder.tableNumber;

      var acts = document.createElement("div");
      acts.className = "co-confirm-actions";

      var trackLink = document.createElement("button");
      trackLink.type = "button";
      trackLink.className = "co-secondary-btn";
      trackLink.textContent = t.tabOrders;
      trackLink.addEventListener("click", function () {
        switchTab("orders");
      });

      acts.appendChild(trackLink);
      ui.confirmBanner.appendChild(ct);
      ui.confirmBanner.appendChild(cm);
      ui.confirmBanner.appendChild(acts);
    } else {
      ui.confirmBanner.style.display = "none";
    }

    if (!summary.items.length) {
      ui.cartEmpty.style.display = "block";
      ui.cartFilled.style.display = "none";
      return;
    }

    ui.cartEmpty.style.display = "none";
    ui.cartFilled.style.display = "block";
    ui.cartList.innerHTML = "";

    summary.items.forEach(function (it) {
      var row = document.createElement("div");
      row.className = "co-cart-row";

      var info = document.createElement("div");
      info.className = "co-cart-row-info";
      var nm = document.createElement("div");
      nm.className = "co-cart-row-name";
      nm.textContent = it.name + (it.variant ? " (" + it.variant + ")" : "");
      var sub = document.createElement("div");
      sub.className = "co-cart-row-sub";
      sub.textContent = formatMoney(it.price * it.qty);
      info.appendChild(nm);
      info.appendChild(sub);

      var ctrls = document.createElement("div");
      ctrls.className = "co-cart-row-ctrls";

      var stepper = document.createElement("div");
      stepper.className = "co-qty-box co-qty-box--compact";
      var stInner = document.createElement("div");
      stInner.className = "co-stepper";

      var mBtn = document.createElement("button");
      mBtn.type = "button";
      mBtn.className = "co-step-btn co-step-btn--minus";
      mBtn.textContent = "-";
      mBtn.addEventListener("click", function () {
        decrementItem(it.id);
      });

      var qNum = document.createElement("span");
      qNum.className = "co-qty-num";
      qNum.textContent = String(it.qty);

      var pBtn = document.createElement("button");
      pBtn.type = "button";
      pBtn.className = "co-step-btn";
      pBtn.textContent = "+";
      pBtn.addEventListener("click", function () {
        incrementItem(it.id, it);
      });

      stInner.appendChild(mBtn);
      stInner.appendChild(qNum);
      stInner.appendChild(pBtn);
      stepper.appendChild(stInner);

      var delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "co-del-btn";
      delBtn.title = "×";
      delBtn.textContent = "×";
      delBtn.addEventListener("click", function () {
        removeCartItem(it.id);
      });

      ctrls.appendChild(stepper);
      ctrls.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(ctrls);
      ui.cartList.appendChild(row);
    });

    var oType = ui.getOrderType ? ui.getOrderType() : "dine_in";
    var fin = bus.computeOrderFinancials ? bus.computeOrderFinancials(summary.items, cafeId, oType, 0) : { totalPrice: summary.total, subtotalPrice: summary.total, taxAmount: 0, serviceCharge: 0, packagingFee: 0, deliveryFee: 0 };
    if (ui.feeBreakdown) {
      var extraLines = [];
      if (fin.taxAmount > 0) extraLines.push([lang === "en" ? "Tax (VAT)" : "مالیات بر ارزش افزوده", formatMoney(fin.taxAmount)]);
      if (fin.serviceCharge > 0) extraLines.push([lang === "en" ? "Service Charge" : "حق سرویس سالن", formatMoney(fin.serviceCharge)]);
      if (fin.packagingFee > 0) extraLines.push([lang === "en" ? "Packaging" : "هزینه بسته‌بندی", formatMoney(fin.packagingFee)]);
      if (fin.deliveryFee > 0) extraLines.push([lang === "en" ? "Delivery Fee" : "هزینه ارسال پیک", formatMoney(fin.deliveryFee)]);
      if (extraLines.length) {
        ui.feeBreakdown.innerHTML = "";
        var subRow = document.createElement("div");
        subRow.className = "co-fee-line";
        subRow.innerHTML = "<span>" + (lang === "en" ? "Subtotal" : "جمع اقلام") + "</span><span>" + formatMoney(fin.subtotalPrice) + "</span>";
        ui.feeBreakdown.appendChild(subRow);
        extraLines.forEach(function (pair) {
          var fl = document.createElement("div");
          fl.className = "co-fee-line";
          var s1 = document.createElement("span");
          s1.textContent = pair[0];
          var s2 = document.createElement("span");
          s2.textContent = pair[1];
          fl.appendChild(s1);
          fl.appendChild(s2);
          ui.feeBreakdown.appendChild(fl);
        });
        ui.feeBreakdown.style.display = "flex";
      } else {
        ui.feeBreakdown.style.display = "none";
      }
    }
    ui.sumRight.textContent = formatMoney(fin.totalPrice);
  }

  function renderOrdersTab() {
    if (!ui.ready) return;
    var orders = bus.getOrders(cafeId);
    ui.ordersList.innerHTML = "";

    if (!orders.length) {
      ui.ordersEmpty.style.display = "block";
      return;
    }

    ui.ordersEmpty.style.display = "none";
    orders.forEach(function (ord) {
      var card = document.createElement("div");
      card.className = "co-order-card";

      var head = document.createElement("div");
      head.className = "co-order-head";

      var codeEl = document.createElement("div");
      codeEl.className = "co-order-code";
      var codeBdi = document.createElement("bdi");
      codeBdi.dir = "ltr";
      codeBdi.textContent = "#" + ord.code;
      codeEl.appendChild(codeBdi);
      if (ord.tableNumber) {
        var tblTxt = /^(?:میز|table)(?:\s|:|$)/i.test(ord.tableNumber) ? ord.tableNumber : t.metaTable + " " + ord.tableNumber;
        codeEl.appendChild(document.createTextNode(" — " + tblTxt));
      }

      var statusKey = ord.status || "new";
      var badge = document.createElement("span");
      badge.className = "co-status-badge co-status--" + statusKey;
      badge.textContent = bus.getStatusLabel(statusKey, lang);

      head.appendChild(codeEl);
      head.appendChild(badge);
      card.appendChild(head);

      var metaParts = [];
      if (ord.customerName) metaParts.push(t.metaCustomer + " " + ord.customerName);
      if (ord.notes) metaParts.push(t.metaNotes + " " + ord.notes);
      if (metaParts.length) {
        var metaEl = document.createElement("div");
        metaEl.className = "co-order-meta";
        metaEl.textContent = metaParts.join("  |  ");
        card.appendChild(metaEl);
      }

      var listEl = document.createElement("div");
      listEl.className = "co-order-items";
      (ord.items || []).forEach(function (it) {
        var line = document.createElement("div");
        line.className = "co-order-item-line";
        var l = document.createElement("span");
        l.textContent = it.qty + " × " + it.name + (it.variant ? " (" + it.variant + ")" : "");
        var r = document.createElement("span");
        r.textContent = it.price > 0 ? bus.formatPrice(it.subtotal) + " " + (ord.currency || currency) : t.freeLabel;
        line.appendChild(l);
        line.appendChild(r);
        listEl.appendChild(line);
      });
      card.appendChild(listEl);

      var foot = document.createElement("div");
      foot.className = "co-order-foot";
      var fl = document.createElement("span");
      fl.textContent = t.totalLabel;
      var fr = document.createElement("span");
      fr.textContent = ord.totalPrice > 0 ? bus.formatPrice(ord.totalPrice) + " " + (ord.currency || currency) : t.freeLabel;
      foot.appendChild(fl);
      foot.appendChild(fr);
      card.appendChild(foot);

      if (ord.hamiStatus && ord.hamiStatus !== "not_synced") {
        var hPill = document.createElement("div");
        hPill.className = "co-hami-pill co-hami-pill--" + ord.hamiStatus;
        var hText = (bus.getHamiStatusLabel ? bus.getHamiStatusLabel(ord.hamiStatus, lang) : ord.hamiStatus);
        if (ord.hamiInvoiceNumber) {
          hText += " (" + ord.hamiInvoiceNumber + ")";
        }
        if (ord.hamiStatus === "rejected" && ord.hamiRejectReason) {
          hText += " — " + ord.hamiRejectReason;
        }
        hPill.textContent = (lang === "en" ? "Hami POS: " : "حامی: ") + hText;
        card.appendChild(hPill);
      }

      ui.ordersList.appendChild(card);
    });
  }

  function renderModalContents() {
    renderCartTab();
    renderOrdersTab();
  }

  function syncAllUI() {
    ensureChrome();
    var cartMap = getCartMap();
    var boxes = document.querySelectorAll(".co-qty-box[data-co-id]");
    for (var i = 0; i < boxes.length; i++) {
      syncSingleBox(boxes[i], cartMap);
    }

    var summary = getCartSummary();
    var cafeOrders = bus.getOrders(cafeId);
    var activeOrdersCount = cafeOrders.filter(function (o) {
      return o.status !== "served" && o.status !== "cancelled";
    }).length;

    ui.countBadge.textContent = String(summary.count);
    ui.totalLabel.textContent = summary.count > 0 ? formatMoney(summary.total) : "";
    ui.mainBtn.style.display = summary.count > 0 ? "flex" : "none";

    var badgeCount = activeOrdersCount > 0 ? activeOrdersCount : cafeOrders.length;
    if (badgeCount > 0) {
      ui.ordersBadge.textContent = String(badgeCount);
      ui.ordersBadge.style.display = "inline-flex";
    } else {
      ui.ordersBadge.style.display = "none";
    }

    var orderingDisabled = Boolean(global.CAFE_ADMIN_ORDERING_DISABLED);
    var showBar = !orderingDisabled && (summary.count > 0 || cafeOrders.length > 0);
    ui.bar.classList.toggle("is-visible", showBar);
    document.body.classList.toggle("co-has-bar", showBar);

    if (ui.tabOrdersBtn) {
      ui.tabOrdersBtn.textContent =
        t.tabOrders + (cafeOrders.length > 0 ? " (" + cafeOrders.length + ")" : "");
    }

    if (ui.backdrop.classList.contains("is-open")) {
      renderModalContents();
    }
  }

  /* ========= Menu-Specific DOM Adapters ========= */

  function initAnsooAdapter() {
    var blocks = document.querySelectorAll(".box .blocks .block");
    for (var i = 0; i < blocks.length; i++) {
      var block = blocks[i];
      if (block.querySelector(".co-qty-box")) continue;
      var titleEl = block.querySelector(".title");
      var ingerEl = block.querySelector(".inger");
      var costEl = block.querySelector(".cost");
      if (!titleEl || !ingerEl || !costEl) continue;

      var name = extractCleanNodeText(titleEl);
      var price = bus.parsePrice(costEl.textContent);
      var id = block.getAttribute("data-co-id") || ("ansoo_" + i);
      var disabled = block.getAttribute("data-co-unavailable") === "true" || block.classList.contains("co-card-unavailable");

      var foot = document.createElement("div");
      foot.className = "co-ansoo-foot";
      costEl.parentNode.insertBefore(foot, costEl);
      foot.appendChild(costEl);
      foot.appendChild(createControl({ id: id, name: name, variant: "", price: price, disabled: disabled }, true));
    }
  }

  function initAugustAdapter() {
    var cards = document.querySelectorAll(".card.bg-dark");
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (card.querySelector(".co-qty-box")) continue;

      var row = card.querySelector(".card-body > .row");
      if (!row) continue;
      var nameEl = row.querySelector(".card-text");
      if (!nameEl) continue;

      var col8s = row.querySelectorAll(".col-8");
      if (col8s.length < 2) continue;
      var priceCol = col8s[1];
      var priceB = priceCol.querySelector("b");
      if (!priceB) continue;

      var btnCol = priceCol.nextElementSibling;
      if (!btnCol || !btnCol.classList.contains("col-4")) continue;

      var hostCol = card.closest(".col-12") || card;
      var name = extractCleanNodeText(nameEl);
      var price = bus.parsePrice(priceB.textContent);
      var id = hostCol.getAttribute("data-co-id") || card.getAttribute("data-co-id") || ("aug_" + hashStr(normKey(name) + "|" + price));
      var disabled = hostCol.getAttribute("data-co-unavailable") === "true" || card.classList.contains("co-card-unavailable");

      priceCol.classList.add("co-aug-price-col");
      btnCol.classList.add("co-aug-btn-col");
      btnCol.appendChild(createControl({ id: id, name: name, variant: "", price: price, disabled: disabled }, true));
    }
  }

  function initFlorenceAdapter() {
    var cards = document.querySelectorAll('[id^="anchor_"]');
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (card.querySelector(".co-qty-box")) continue;

      var pid = card.id.replace("anchor_", "");
      var titleEl = document.getElementById("pname_" + pid) || card.querySelector("p");
      var fEl = card.querySelector("f.darklighttext");
      var footCol = fEl ? fEl.parentNode : null;
      if (!titleEl || !fEl || !footCol) continue;

      var bEl = fEl.querySelector("b");
      var priceText = bEl ? bEl.textContent : fEl.textContent;
      var name = extractCleanNodeText(titleEl);
      var price = bus.parsePrice(priceText);
      var id = card.getAttribute("data-co-id") || ("flr_" + pid);
      var disabled =
        card.getAttribute("data-co-unavailable") === "true" ||
        Boolean(card.querySelector(".co-stamp-overlay, .co-card-unavailable, img[src*='unavailable.png']"));

      footCol.classList.add("co-florence-foot");
      footCol.appendChild(createControl({ id: id, name: name, variant: "", price: price, disabled: disabled }, true));
    }
  }

  function initBriocheAdapter() {
    var cols = document.querySelectorAll(".section_products .col-lg-4.col-md-6[data-cat]");
    for (var i = 0; i < cols.length; i++) {
      var col = cols[i];
      if (col.querySelector(".co-qty-box")) continue;

      var titleLink = col.querySelector(".featured-item-text h3 a, .featured-item-text h3");
      var name = extractCleanNodeText(titleLink);
      if (!name) continue;
      var disabled = col.getAttribute("data-co-unavailable") === "true" || Boolean(col.querySelector(".co-card-unavailable, .co-stamp-overlay"));
      var adminId = col.getAttribute("data-admin-id");

      var subRows = col.querySelectorAll(".subitem_row");
      if (subRows.length > 0) {
        for (var j = 0; j < subRows.length; j++) {
          var sr = subRows[j];
          if (sr.querySelector(".co-qty-box")) continue;
          var parts = sr.children;
          var variantLabel = parts[1] ? cleanText(parts[1].textContent) : "";
          var bEl = parts[2] ? parts[2].querySelector("b") : null;
          var vPrice = bus.parsePrice(bEl ? bEl.textContent : (parts[2] ? parts[2].textContent : "0"));
          var vId = sr.getAttribute("data-admin-var-id") || ("br_" + hashStr(normKey(name) + "|" + normKey(variantLabel) + "|" + vPrice));

          var holder = document.createElement("div");
          holder.className = "co-brioche-subrow-btn";
          holder.appendChild(
            createControl({ id: vId, name: name, variant: variantLabel, price: vPrice, disabled: disabled }, true)
          );
          sr.appendChild(holder);
        }
      } else {
        var btnSlot = col.querySelector(".featured-item-btn");
        if (!btnSlot) continue;
        var priceH3 = col.querySelector(".text-item-subitem .right h3");
        var rawPrice = priceH3 ? priceH3.textContent : col.getAttribute("data-min-price");
        var price = bus.parsePrice(rawPrice);
        var id = adminId || ("br_" + hashStr(normKey(name) + "|" + price));

        btnSlot.appendChild(createControl({ id: id, name: name, variant: "", price: price, disabled: disabled }, true));
      }
    }
  }

  function runAdapters() {
    if (cafeId === "ansoo") initAnsooAdapter();
    else if (cafeId === "august") initAugustAdapter();
    else if (cafeId === "florence") initFlorenceAdapter();
    else if (cafeId === "brioche") initBriocheAdapter();
  }

  function init() {
    applyThemeVars();
    syncLiveConfig();
    ensureChrome();
    runAdapters();
    syncAllUI();
    bus.subscribe(function () {
      syncAllUI();
    });
    global.addEventListener("focus", syncAllUI);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) syncAllUI();
    });
  }

  global.CafeOrderUI = {
    createControl: createControl,
    refreshUI: syncAllUI,
    openModal: openModal,
    closeModal: closeModal,
    makeTemplateItemId: function (name, variant, price) {
      return "tpl_" + hashStr(normKey(name) + "|" + normKey(variant || "") + "|" + bus.parsePrice(price));
    },
    getCartSummary: getCartSummary,
    clearCart: clearCart,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(window);

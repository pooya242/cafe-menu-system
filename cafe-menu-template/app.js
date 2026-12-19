(function () {
  "use strict";

  const DATA = window.CAFE_MENU_DATA || { cafe: {}, categories: [], products: [] };

  function safeGetStorage(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeSetStorage(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch (e) {
      // ignore storage errors on restricted file:// origins
    }
  }

  function normFa(str) {
    return String(str || "")
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/ة/g, "ه")
      .replace(/[أإآ]/g, "ا")
      .trim()
      .toLowerCase();
  }

  const state = {
    category: "all",
    search: "",
    sort: "default",
    theme: safeGetStorage("cafe_menu_theme", window.CAFE_MENU_DEFAULT_THEME || "light"),
  };

  // المان‌های صفحه
  const els = {
    brandName: document.getElementById("cafeBrandName"),
    categoryStrip: document.getElementById("categoryStrip"),
    sectionTitle: document.getElementById("sectionTitle"),
    productGrid: document.getElementById("productGrid"),
    emptyState: document.getElementById("emptyState"),
    searchInput: document.getElementById("searchInput"),
    clearSearchBtn: document.getElementById("clearSearchBtn"),
    searchSubmitBtn: document.getElementById("searchSubmitBtn"),
    resetFiltersBtn: document.getElementById("resetFiltersBtn"),
    sortBtn: document.getElementById("sortBtn"),
    sortMenu: document.getElementById("sortMenu"),
    optionsBtn: document.getElementById("optionsBtn"),
    optionsMenu: document.getElementById("optionsMenu"),
    themeBtn: document.getElementById("themeBtn"),
    themeIconMoon: document.getElementById("themeIconMoon"),
    themeIconSun: document.getElementById("themeIconSun"),
    aboutBtn: document.getElementById("aboutBtn"),
    menuAboutItem: document.getElementById("menuAboutItem"),
    shareBtn: document.getElementById("shareBtn"),
    productModal: document.getElementById("productModal"),
    closeProductModal: document.getElementById("closeProductModal"),
    modalImageWrap: document.getElementById("modalImageWrap"),
    modalImage: document.getElementById("modalImage"),
    modalAvailability: document.getElementById("modalAvailability"),
    modalCategoryTag: document.getElementById("modalCategoryTag"),
    modalTitle: document.getElementById("modalTitle"),
    modalEnTitle: document.getElementById("modalEnTitle"),
    modalDesc: document.getElementById("modalDesc"),
    modalVariants: document.getElementById("modalVariants"),
    aboutModal: document.getElementById("aboutModal"),
    closeAboutModal: document.getElementById("closeAboutModal"),
    aboutLogo: document.getElementById("aboutLogo"),
    aboutTitle: document.getElementById("aboutTitle"),
    aboutTagline: document.getElementById("aboutTagline"),
    aboutDetails: document.getElementById("aboutDetails"),
    toast: document.getElementById("toast"),
  };

  function formatPrice(value) {
    if (value === 0) return "رایگان";
    return Number(value).toLocaleString("en-US");
  }

  function getMinPrice(product) {
    if (Array.isArray(product.variants) && product.variants.length > 0) {
      return Math.min.apply(
        null,
        product.variants.map(function (v) {
          return Number(v.price) || 0;
        })
      );
    }
    return Number(product.price) || 0;
  }

  function getCategoryTitle(catId) {
    const found = DATA.categories.find(function (c) {
      return c.id === catId;
    });
    return found ? found.title : "تمامی محصولات";
  }

  function applyTheme(theme) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    safeSetStorage("cafe_menu_theme", state.theme);
    const isDark = state.theme === "dark";
    els.themeIconMoon.hidden = isDark;
    els.themeIconSun.hidden = !isDark;
  }

  let toastTimer = null;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.hidden = true;
    }, 2400);
  }

  function closeAllDropdowns() {
    els.sortMenu.hidden = true;
    els.sortBtn.setAttribute("aria-expanded", "false");
    els.optionsMenu.hidden = true;
    els.optionsBtn.setAttribute("aria-expanded", "false");
  }

  function renderCategories() {
    els.categoryStrip.innerHTML = "";
    DATA.categories.forEach(function (cat) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cat-chip" + (state.category === cat.id ? " active" : "");
      btn.dataset.id = cat.id;

      const iconBox = document.createElement("div");
      iconBox.className = "cat-icon-box";
      iconBox.textContent = cat.icon || "☕";

      const title = document.createElement("span");
      title.className = "cat-title";
      title.textContent = cat.title;

      const sub = document.createElement("span");
      sub.className = "cat-sub";
      sub.textContent = cat.subtitle || "";

      btn.appendChild(iconBox);
      btn.appendChild(title);
      btn.appendChild(sub);

      btn.addEventListener("click", function () {
        state.category = cat.id;
        renderCategories();
        renderProducts();
      });

      els.categoryStrip.appendChild(btn);
    });
  }

  function buildVariantRow(label, price, icon, item, hasVariants) {
    const row = document.createElement("div");
    row.className = "variant-row";

    const labelWrap = document.createElement("span");
    labelWrap.className = "variant-label-wrap";

    if (icon) {
      const dot = document.createElement("span");
      dot.className = "variant-dot";
      dot.textContent = icon;
      labelWrap.appendChild(dot);
    }

    const labelText = document.createElement("span");
    labelText.textContent = label;
    labelWrap.appendChild(labelText);

    const curLabel = (DATA.cafe && DATA.cafe.currency) || "تومان";
    const priceEl = document.createElement("span");
    priceEl.className = "variant-price";
    if (price === 0) {
      priceEl.textContent = "رایگان";
    } else {
      priceEl.innerHTML = formatPrice(price) + " <small>" + curLabel + "</small>";
    }

    row.appendChild(labelWrap);
    if (item && window.CafeOrderUI && typeof window.CafeOrderUI.createControl === "function") {
      const actionWrap = document.createElement("div");
      actionWrap.className = "co-tpl-variant-actions";
      actionWrap.appendChild(priceEl);
      const variantName = hasVariants ? label : "";
      const baseId = item.id ? "tpl_" + String(item.id) : "tpl_" + normFa(item.title).replace(/\s+/g, "_");
      const itemId = variantName ? baseId + "_" + variantName.replace(/\s+/g, "_") : baseId;
      actionWrap.appendChild(
        window.CafeOrderUI.createControl(
          {
            id: itemId,
            name: item.title,
            variant: variantName,
            price: price,
            disabled: item.available === false,
          },
          true
        )
      );
      row.appendChild(actionWrap);
    } else {
      row.appendChild(priceEl);
    }
    return row;
  }

  function getFilteredProducts() {
    const q = normFa(state.search);
    let list = DATA.products.filter(function (item) {
      const matchCat = state.category === "all" || item.category === state.category;
      if (!matchCat) return false;
      if (!q) return true;
      const haystack = normFa(
        [
          item.title || "",
          item.enTitle || "",
          item.description || "",
          Array.isArray(item.variants)
            ? item.variants
                .map(function (v) {
                  return v.label;
                })
                .join(" ")
            : "",
        ].join(" ")
      );
      return haystack.indexOf(q) !== -1;
    });

    if (state.sort === "price-asc") {
      list = list.slice().sort(function (a, b) {
        return getMinPrice(a) - getMinPrice(b);
      });
    } else if (state.sort === "price-desc") {
      list = list.slice().sort(function (a, b) {
        return getMinPrice(b) - getMinPrice(a);
      });
    }
    return list;
  }

  function renderProducts() {
    const items = getFilteredProducts();
    const catName = getCategoryTitle(state.category);
    els.sectionTitle.textContent = catName + " (" + items.length + ")";
    els.productGrid.innerHTML = "";

    if (items.length === 0) {
      els.emptyState.hidden = false;
      return;
    }
    els.emptyState.hidden = true;

    items.forEach(function (item) {
      const card = document.createElement("article");
      card.className = "product-card";
      if (item.id) card.setAttribute("data-co-id", "tpl_" + String(item.id));
      card.tabIndex = 0;

      if (item.image) {
        const imgWrap = document.createElement("div");
        imgWrap.className = "card-image-wrap";

        const img = document.createElement("img");
        img.src = item.image;
        img.alt = item.title;
        img.loading = "lazy";
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);
      }

      const content = document.createElement("div");
      content.className = "card-content";

      const headerRow = document.createElement("div");
      headerRow.className = "card-header-row";

      const titleBox = document.createElement("div");
      const h3 = document.createElement("h3");
      h3.className = "card-title";
      h3.textContent = item.title;
      titleBox.appendChild(h3);

      if (item.enTitle) {
        const en = document.createElement("p");
        en.className = "card-en-title";
        en.textContent = item.enTitle;
        titleBox.appendChild(en);
      }
      headerRow.appendChild(titleBox);

      if (!item.image && item.available === false) {
        const badge = document.createElement("span");
        badge.className = "status-pill unavailable";
        badge.textContent = "ناموجود";
        headerRow.appendChild(badge);
      }

      content.appendChild(headerRow);

      if (item.description) {
        const desc = document.createElement("p");
        desc.className = "card-desc";
        desc.textContent = item.description;
        content.appendChild(desc);
      }

      const divider = document.createElement("hr");
      divider.className = "card-divider";
      content.appendChild(divider);

      const variantsList = document.createElement("div");
      variantsList.className = "variants-list";
      if (Array.isArray(item.variants) && item.variants.length > 0) {
        item.variants.forEach(function (v) {
          variantsList.appendChild(buildVariantRow(v.label, v.price, v.icon, item, true));
        });
      } else {
        variantsList.appendChild(buildVariantRow("قیمت", item.price || 0, "", item, false));
      }
      content.appendChild(variantsList);
      card.appendChild(content);

      if (item.available === false) {
        card.setAttribute("data-co-unavailable", "true");
        if (window.CAFE_ADMIN_RUNTIME && window.CAFE_ADMIN_RUNTIME.applyStamp) {
          window.CAFE_ADMIN_RUNTIME.applyStamp(card, true, false, false);
        }
      }

      const openDetail = function () {
        openProductModal(item);
      };
      card.addEventListener("click", function (e) {
        if (e.target.closest && e.target.closest(".co-qty-box")) return;
        openDetail();
      });
      card.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openDetail();
        }
      });

      els.productGrid.appendChild(card);
    });
  }

  function openProductModal(item) {
    if (item.image) {
      els.modalImage.src = item.image;
      els.modalImage.alt = item.title;
      els.modalImageWrap.hidden = false;
    } else {
      els.modalImageWrap.hidden = true;
    }

    const isAvail = item.available !== false;
    els.modalAvailability.textContent = isAvail ? "✓ موجود" : "ناموجود";
    els.modalAvailability.className = "status-pill" + (isAvail ? "" : " unavailable");
    els.modalCategoryTag.textContent = getCategoryTitle(item.category);
    els.modalTitle.textContent = item.title;
    els.modalEnTitle.textContent = item.enTitle || "";
    els.modalEnTitle.hidden = !item.enTitle;
    els.modalDesc.textContent = item.description || "توضیحاتی برای این محصول ثبت نشده است.";

    els.modalVariants.innerHTML = "";
    if (Array.isArray(item.variants) && item.variants.length > 0) {
      item.variants.forEach(function (v) {
        els.modalVariants.appendChild(buildVariantRow(v.label, v.price, v.icon, item, true));
      });
    } else {
      els.modalVariants.appendChild(buildVariantRow("قیمت", item.price || 0, "", item, false));
    }

    els.productModal.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModals() {
    els.productModal.hidden = true;
    els.aboutModal.hidden = true;
    document.body.style.overflow = "";
  }

  function renderAboutInfo() {
    const cafe = DATA.cafe || {};
    document.title = (cafe.name || "منوی دیجیتال کافه") + " | منوی دیجیتال";
    els.brandName.textContent = cafe.name || "منوی کافه";
    els.aboutLogo.innerHTML = "";
    if (cafe.logoImage) {
      const logoImg = document.createElement("img");
      logoImg.src = cafe.logoImage;
      logoImg.alt = cafe.name || "لوگو";
      logoImg.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:inherit;";
      els.aboutLogo.appendChild(logoImg);
    } else {
      els.aboutLogo.textContent = cafe.logoText || "☕";
    }
    els.aboutTitle.textContent = cafe.name || "منوی کافه";
    els.aboutTagline.textContent = cafe.tagline || "";

    const rawPhone = String(cafe.phone || "");
    const phoneDigits = rawPhone
      .replace(/[۰-۹]/g, function (d) { return String("123456789".indexOf(d)); })
      .replace(/[٠-٩]/g, function (d) { return String("123456789".indexOf(d)); })
      .replace(/[^\d+]/g, "");

    const rows = [
      { label: "آدرس", value: cafe.address },
      { label: "ساعات کاری", value: cafe.hours },
      { label: "تلفن", value: cafe.phone, href: phoneDigits.length >= 6 ? "tel:" + phoneDigits : "" },
      { label: "اینستاگرام", value: cafe.instagram ? "مشاهده صفحه" : "", href: cafe.instagram, ext: true },
      { label: "مسیریابی", value: cafe.mapUrl ? "باز کردن روی نقشه" : "", href: cafe.mapUrl, ext: true },
    ];

    els.aboutDetails.innerHTML = "";
    rows.forEach(function (r) {
      if (!r.value) return;
      const div = document.createElement("div");
      div.className = "about-row";

      const k = document.createElement("strong");
      k.textContent = r.label;
      div.appendChild(k);

      if (r.href) {
        const a = document.createElement("a");
        a.href = r.href;
        a.textContent = r.value;
        if (r.ext) {
          a.target = "_blank";
          a.rel = "noopener noreferrer";
        }
        div.appendChild(a);
      } else {
        const span = document.createElement("span");
        span.textContent = r.value;
        div.appendChild(span);
      }
      els.aboutDetails.appendChild(div);
    });
  }

  // رویدادها
  els.searchInput.addEventListener("input", function (e) {
    state.search = e.target.value;
    els.clearSearchBtn.hidden = !state.search;
    renderProducts();
  });

  els.clearSearchBtn.addEventListener("click", function () {
    state.search = "";
    els.searchInput.value = "";
    els.clearSearchBtn.hidden = true;
    renderProducts();
    els.searchInput.focus();
  });

  els.searchSubmitBtn.addEventListener("click", function () {
    els.searchInput.focus();
    renderProducts();
  });

  els.resetFiltersBtn.addEventListener("click", function () {
    state.category = "all";
    state.search = "";
    state.sort = "default";
    els.searchInput.value = "";
    els.clearSearchBtn.hidden = true;
    document.querySelectorAll(".sort-option").forEach(function (b) {
      b.classList.toggle("active", b.dataset.sort === "default");
    });
    renderCategories();
    renderProducts();
  });

  els.sortBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    const willOpen = els.sortMenu.hidden;
    closeAllDropdowns();
    els.sortMenu.hidden = !willOpen;
    els.sortBtn.setAttribute("aria-expanded", String(willOpen));
  });

  document.querySelectorAll(".sort-option").forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.sort = btn.dataset.sort;
      document.querySelectorAll(".sort-option").forEach(function (b) {
        b.classList.toggle("active", b === btn);
      });
      closeAllDropdowns();
      renderProducts();
    });
  });

  els.optionsBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    const willOpen = els.optionsMenu.hidden;
    closeAllDropdowns();
    els.optionsMenu.hidden = !willOpen;
    els.optionsBtn.setAttribute("aria-expanded", String(willOpen));
  });

  els.themeBtn.addEventListener("click", function () {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  function openAbout() {
    closeAllDropdowns();
    els.aboutModal.hidden = false;
    document.body.style.overflow = "hidden";
  }

  els.aboutBtn.addEventListener("click", openAbout);
  els.menuAboutItem.addEventListener("click", openAbout);

  function copyWithTextarea(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  els.shareBtn.addEventListener("click", function () {
    closeAllDropdowns();
    const url = window.location.href;
    if (navigator.share) {
      navigator.share({ title: DATA.cafe.name || "منوی کافه", url: url }).catch(function () {});
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        function () {
          showToast("لینک منو کپی شد");
        },
        function () {
          if (copyWithTextarea(url)) {
            showToast("لینک منو کپی شد");
          } else {
            showToast("آدرس صفحه را از نوار مرورگر کپی کنید");
          }
        }
      );
    } else if (copyWithTextarea(url)) {
      showToast("لینک منو کپی شد");
    } else {
      showToast("آدرس صفحه را از نوار مرورگر کپی کنید");
    }
  });

  els.closeProductModal.addEventListener("click", closeModals);
  els.closeAboutModal.addEventListener("click", closeModals);

  [els.productModal, els.aboutModal].forEach(function (modal) {
    modal.addEventListener("click", function (e) {
      if (e.target === modal) closeModals();
    });
  });

  document.addEventListener("click", closeAllDropdowns);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      closeAllDropdowns();
      closeModals();
    }
  });

  // شروع برنامه
  applyTheme(state.theme);
  renderAboutInfo();
  renderCategories();
  renderProducts();
})();

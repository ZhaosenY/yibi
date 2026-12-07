(() => {
  "use strict";

  const STORAGE_KEY = "yibi.records.v1";
  const PREFS_KEY = "yibi.prefs.v1";
  const MAX_NOTE_LENGTH = 50;
  const SWIPE_WIDTH = 96;
  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  const CATEGORIES = {
    food: { label: "餐饮", icon: "i-food", className: "cat-food" },
    transport: { label: "交通", icon: "i-transport", className: "cat-transport" },
    daily: { label: "日用", icon: "i-daily", className: "cat-daily" },
    study: { label: "学习", icon: "i-study", className: "cat-study" },
    other: { label: "其他", icon: "i-other", className: "cat-other" }
  };

  const moneyFormatter = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const elements = {
    form: document.querySelector("#entry-form"),
    amount: document.querySelector("#amount"),
    amountLine: document.querySelector("#amount-line"),
    amountError: document.querySelector("#amount-error"),
    note: document.querySelector("#note"),
    todayLabel: document.querySelector("#today-label"),
    summaryLabel: document.querySelector("#summary-label"),
    monthLabel: document.querySelector("#month-label"),
    prevMonth: document.querySelector("#prev-month"),
    nextMonth: document.querySelector("#next-month"),
    monthReturn: document.querySelector("#month-return"),
    totalAmount: document.querySelector("#total-amount"),
    monthCount: document.querySelector("#month-count"),
    recordsTitle: document.querySelector("#records-title"),
    recordList: document.querySelector("#record-list"),
    recordCount: document.querySelector("#record-count"),
    dayFilter: document.querySelector("#day-filter"),
    dayTotal: document.querySelector("#day-total"),
    dayClear: document.querySelector("#day-clear"),
    emptyState: document.querySelector("#empty-state"),
    emptyTitle: document.querySelector("#empty-title"),
    emptyCopy: document.querySelector("#empty-copy"),
    backfillToggle: document.querySelector("#backfill-toggle"),
    backfillFields: document.querySelector("#backfill-fields"),
    backdate: document.querySelector("#backdate"),
    backtime: document.querySelector("#backtime"),
    backfillError: document.querySelector("#backfill-error"),
    storageWarning: document.querySelector("#storage-warning"),
    toast: document.querySelector("#toast"),
    toastMessage: document.querySelector("#toast-message"),
    toastAction: document.querySelector("#toast-action")
  };

  const startupDate = new Date();
  let records = [];
  let storageAvailable = true;
  let lastCategory = "food";
  let lastAddedId = null;
  let lastDayKey = "";
  let lastCurrentMonthKey = getMonthKey(startupDate);
  let viewYear = startupDate.getFullYear();
  let viewMonth = startupDate.getMonth();
  let viewDay = "";
  let toastTimer = 0;
  let pendingToastAction = null;
  let newRecordTimer = 0;
  let activeSwipe = null;
  let suppressClickUntil = 0;

  init();

  function init() {
    storageAvailable = checkStorage();
    elements.storageWarning.hidden = storageAvailable;

    records = readRecords();
    const prefs = readPrefs();
    lastCategory = CATEGORIES[prefs.lastCategory] ? prefs.lastCategory : "food";
    setSelectedCategory(lastCategory);

    bindEvents();
    setBackfillDefaults();
    syncBackfillFields();
    updateDateLabels();
    renderAll();
    registerServiceWorker();

    window.setInterval(checkDateRollover, 30_000);
  }

  /* Storage */

  function checkStorage() {
    try {
      const key = "__yibi_storage_test__";
      localStorage.setItem(key, "1");
      localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  function readRecords() {
    let raw;

    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch {
      return [];
    }

    if (!raw) return [];

    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(sanitizeRecord)
        .filter(Boolean)
        .sort(sortNewestFirst);
    } catch {
      return [];
    }
  }

  function sanitizeRecord(raw) {
    if (!raw || typeof raw !== "object") return null;

    const amountCents = Number(raw.amountCents);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return null;

    const category = CATEGORIES[raw.category] ? raw.category : "other";
    const createdAt = new Date(raw.createdAt);
    if (Number.isNaN(createdAt.getTime())) return null;

    const occurredDate = raw.occurredAt ? new Date(raw.occurredAt) : createdAt;
    const occurredAt = Number.isNaN(occurredDate.getTime()) ? createdAt : occurredDate;

    const note = typeof raw.note === "string" ? raw.note.slice(0, MAX_NOTE_LENGTH) : "";
    const id = typeof raw.id === "string" && raw.id ? raw.id : makeId();

    return {
      id,
      amountCents,
      category,
      note,
      createdAt: createdAt.toISOString(),
      occurredAt: occurredAt.toISOString(),
      backfilled: raw.backfilled === true
    };
  }

  function persistRecords() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
      return true;
    } catch {
      storageAvailable = false;
      elements.storageWarning.hidden = false;
      return false;
    }
  }

  function readPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ lastCategory }));
    } catch {
      // Preference persistence is optional; the entry itself is already saved.
    }
  }

  function showStorageWarning() {
    storageAvailable = false;
    elements.storageWarning.hidden = false;
  }

  /* Rendering */

  function renderAll() {
    renderSummary();
    renderRecords();
  }

  function renderSummary() {
    const selectedMonth = new Date(viewYear, viewMonth, 1);
    const now = new Date();
    const isCurrent = isSameMonth(selectedMonth, now);
    let total = 0;
    let count = 0;

    for (const record of records) {
      const date = getRecordDate(record);
      if (isSameMonth(date, selectedMonth)) {
        total += record.amountCents;
        count += 1;
      }
    }

    elements.summaryLabel.textContent = isCurrent ? "本月支出" : "当月支出";
    elements.totalAmount.textContent = formatMoney(total);
    elements.monthCount.textContent = String(count);
    elements.monthLabel.textContent = `${viewYear}年${viewMonth + 1}月`;
    elements.nextMonth.disabled = isCurrent;
    elements.nextMonth.setAttribute(
      "aria-label",
      isCurrent ? "已经是本月" : "查看下一个月"
    );
    elements.monthReturn.hidden = isCurrent;
  }

  function renderRecords() {
    const selectedMonth = new Date(viewYear, viewMonth, 1);
    const isCurrent = isSameMonth(selectedMonth, new Date());
    const selectedDay = viewDay ? dateFromDateKey(viewDay) : null;
    const visibleRecords = records
      .filter((record) => {
        const date = getRecordDate(record);
        if (!isSameMonth(date, selectedMonth)) return false;
        return !selectedDay || getDateKey(date) === viewDay;
      })
      .sort(sortNewestFirst);
    const recordLabel = selectedDay
      ? `${selectedDay.getMonth() + 1}月${selectedDay.getDate()}日流水`
      : isCurrent
        ? "本月流水"
        : `${viewMonth + 1}月流水`;
    const dayTotal = selectedDay
      ? visibleRecords.reduce((sum, record) => sum + record.amountCents, 0)
      : 0;

    elements.recordList.replaceChildren();

    const fragment = document.createDocumentFragment();
    for (const record of visibleRecords) {
      fragment.append(buildRecordElement(record));
    }
    elements.recordList.append(fragment);

    const hasRecords = visibleRecords.length > 0;
    elements.recordList.hidden = !hasRecords;
    elements.emptyState.hidden = hasRecords;
    elements.recordsTitle.textContent = recordLabel;
    elements.recordList.setAttribute("aria-label", `${recordLabel}，按时间倒序`);
    elements.recordCount.textContent = `${visibleRecords.length} 笔`;
    elements.dayFilter.value = viewDay;
    elements.dayTotal.textContent = selectedDay ? `合计 ¥${formatMoney(dayTotal)}` : "";
    elements.dayClear.hidden = !selectedDay;
    elements.emptyTitle.textContent = selectedDay
      ? `${selectedDay.getMonth() + 1}月${selectedDay.getDate()}日没有记录`
      : isCurrent
        ? "还没有一笔"
        : `${viewMonth + 1}月没有记录`;
    elements.emptyCopy.textContent = selectedDay
      ? "可以在上面补记这一天，\n或点「整月」查看这个月。"
      : isCurrent
        ? "从上面记下第一笔，\n它会安静地待在这里。"
        : "换个月看看，或回到本月记一笔。";

    window.clearTimeout(newRecordTimer);
    if (lastAddedId) {
      newRecordTimer = window.setTimeout(() => {
        const node = findRecordNode(lastAddedId);
        if (node) node.classList.remove("is-new");
        lastAddedId = null;
      }, 420);
    }

    closeOpenRecords();
  }

  function buildRecordElement(record) {
    const category = CATEGORIES[record.category];
    const date = getRecordDate(record);

    const item = document.createElement("li");
    item.className = "record";
    item.dataset.id = record.id;
    if (record.id === lastAddedId) item.classList.add("is-new");

    const action = document.createElement("div");
    action.className = "record-action";

    const deleteButton = document.createElement("button");
    deleteButton.className = "delete-button";
    deleteButton.type = "button";
    deleteButton.dataset.action = "delete";
    deleteButton.textContent = "删除";
    deleteButton.setAttribute(
      "aria-label",
      `删除${record.backfilled ? "补记的" : ""}${formatRecordTime(date)}的${
        category.label
      }支出，${formatMoney(record.amountCents)}元${
        record.note ? `，备注：${record.note}` : ""
      }`
    );
    action.append(deleteButton);

    const body = document.createElement("div");
    body.className = "record-body";

    const iconWrap = document.createElement("span");
    iconWrap.className = `record-icon ${category.className}`;
    iconWrap.append(makeIcon(category.icon));

    const copy = document.createElement("div");
    copy.className = "record-copy";

    const title = document.createElement("p");
    title.className = "record-title";

    const categoryLabel = document.createElement("span");
    categoryLabel.className = "record-category";
    categoryLabel.textContent = category.label;
    title.append(categoryLabel);

    if (record.note) {
      const note = document.createElement("span");
      note.className = "record-note";
      note.textContent = record.note;
      title.append(note);
    }

    const time = document.createElement("p");
    time.className = "record-time";
    if (record.backfilled) {
      const badge = document.createElement("span");
      badge.className = "record-backfill";
      badge.textContent = "补记";
      time.append(badge, document.createTextNode(formatRecordTime(date)));
    } else {
      time.textContent = formatRecordTime(date);
    }

    copy.append(title, time);

    const amount = document.createElement("p");
    amount.className = "record-amount";

    const sign = document.createElement("span");
    sign.className = "amount-sign";
    sign.textContent = "−";
    sign.setAttribute("aria-hidden", "true");

    const currency = document.createElement("span");
    currency.className = "amount-currency";
    currency.textContent = "¥";
    currency.setAttribute("aria-hidden", "true");

    amount.append(sign, currency, document.createTextNode(formatMoney(record.amountCents)));

    body.append(iconWrap, copy, amount);
    item.append(action, body);
    return item;
  }

  function makeIcon(iconId) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");

    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#${iconId}`);
    svg.append(use);
    return svg;
  }

  function updateDateLabels(now = new Date()) {
    const wasViewingCurrent =
      !viewDay &&
      getMonthKey(new Date(viewYear, viewMonth, 1)) === lastCurrentMonthKey;

    lastCurrentMonthKey = getMonthKey(now);
    if (wasViewingCurrent) {
      viewYear = now.getFullYear();
      viewMonth = now.getMonth();
    }

    lastDayKey = getDayKey(now);
    elements.dayFilter.max = getDateKey(now);
    elements.todayLabel.textContent = `${now.getMonth() + 1}月${now.getDate()}日 · ${
      WEEKDAYS[now.getDay()]
    }`;
  }

  function jumpToCurrentMonth(date = new Date()) {
    viewYear = date.getFullYear();
    viewMonth = date.getMonth();
    viewDay = "";
    updateDateLabels();
  }

  function goToDay(date) {
    viewYear = date.getFullYear();
    viewMonth = date.getMonth();
    viewDay = getDateKey(date);
    updateDateLabels();
  }

  function shiftMonth(offset) {
    const target = new Date(viewYear, viewMonth + offset, 1);
    if (target > new Date()) return;

    viewYear = target.getFullYear();
    viewMonth = target.getMonth();
    viewDay = "";
    renderAll();
  }

  function handleDayFilterChange() {
    const value = elements.dayFilter.value;
    if (!value) {
      viewDay = "";
      renderAll();
      return;
    }

    const picked = dateFromDateKey(value);
    const now = new Date();
    const endOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999
    );

    if (!picked || picked > endOfToday) {
      elements.dayFilter.value = viewDay;
      return;
    }

    goToDay(picked);
    renderAll();
  }

  function clearDayFilter() {
    viewDay = "";
    renderAll();
  }

  function checkDateRollover() {
    const key = getDayKey(new Date());
    if (key !== lastDayKey) {
      updateDateLabels();
      renderAll();
    }
  }

  /* Form */

  function setBackfillDefaults(force = false) {
    const now = new Date();
    const defaultDate = (viewDay && dateFromDateKey(viewDay)) || now;

    elements.backdate.max = getDateKey(now);

    if (force || !elements.backdate.value) {
      elements.backdate.value = getDateKey(defaultDate);
    }
    if (force || !elements.backtime.value) {
      elements.backtime.value = getTimeInputValue(now);
    }

    updateBackfillTimeLimit();
  }

  function updateBackfillTimeLimit() {
    const now = new Date();
    elements.backdate.max = getDateKey(now);
    elements.backtime.max =
      elements.backdate.value === getDateKey(now) ? getTimeInputValue(now) : "";
  }

  function syncBackfillFields() {
    const active = elements.backfillToggle.checked;
    elements.backfillFields.hidden = !active;
    elements.note.placeholder = active
      ? "备注（可选，可写补记原因）"
      : "备注（可选）";

    if (active) {
      setBackfillDefaults(true);
      clearBackfillError();
    } else {
      clearBackfillError();
    }
  }

  function resetBackfillForm() {
    elements.backfillToggle.checked = false;
    elements.backfillFields.hidden = true;
    elements.note.placeholder = "备注（可选）";
    clearBackfillError();
    setBackfillDefaults(true);
  }

  function parseBackfillDateTime(now) {
    const date = dateFromDateKey(elements.backdate.value);
    const match = /^(\d{1,2}):(\d{2})$/.exec(elements.backtime.value);

    if (!date) {
      showBackfillError("请选择补记的日期");
      elements.backdate.focus({ preventScroll: true });
      return null;
    }

    if (!match) {
      showBackfillError("请选择补记的时间");
      elements.backtime.focus({ preventScroll: true });
      return null;
    }

    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) {
      showBackfillError("补记时间格式不正确");
      elements.backtime.focus({ preventScroll: true });
      return null;
    }

    const occurredAt = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      hours,
      minutes,
      0,
      0
    );

    if (occurredAt > now) {
      showBackfillError("补记时间不能晚于现在");
      elements.backtime.focus({ preventScroll: true });
      return null;
    }

    clearBackfillError();
    return occurredAt;
  }

  function showBackfillError(message) {
    elements.backfillError.textContent = message;
    elements.backfillError.hidden = false;
    elements.backdate.setAttribute("aria-invalid", "true");
    elements.backtime.setAttribute("aria-invalid", "true");
  }

  function clearBackfillError() {
    elements.backfillError.textContent = "";
    elements.backfillError.hidden = true;
    elements.backdate.removeAttribute("aria-invalid");
    elements.backtime.removeAttribute("aria-invalid");
  }

  function handleSubmit(event) {
    event.preventDefault();

    const cents = parseAmountToCents(elements.amount.value);
    if (!cents) {
      showAmountError("请输入大于 0 的金额");
      elements.amount.focus({ preventScroll: true });
      return;
    }

    const selected = elements.form.querySelector('input[name="category"]:checked');
    const category = selected && CATEGORIES[selected.value] ? selected.value : "other";
    const note = normalizeNote(elements.note.value);
    const createdAt = new Date();
    let occurredAt = createdAt;
    const backfilled = elements.backfillToggle.checked;

    if (backfilled) {
      const parsed = parseBackfillDateTime(createdAt);
      if (!parsed) return;
      occurredAt = parsed;
    }

    const record = {
      id: makeId(),
      amountCents: cents,
      category,
      note,
      createdAt: createdAt.toISOString(),
      occurredAt: occurredAt.toISOString(),
      backfilled
    };

    const previousRecords = records;
    records = [record, ...records].sort(sortNewestFirst);

    if (!persistRecords()) {
      records = previousRecords;
      showStorageWarning();
      showToast("保存失败，请检查浏览器的存储权限");
      return;
    }

    lastCategory = category;
    lastAddedId = record.id;
    savePrefs();

    elements.amount.value = "";
    elements.note.value = "";
    clearAmountError();
    resetBackfillForm();

    if (backfilled) {
      goToDay(occurredAt);
      renderAll();
      showToast(`已补记 ¥${formatMoney(cents)}`, {
        actionLabel: "撤销",
        onAction: () => undoAddedRecord(record.id)
      });
    } else {
      jumpToCurrentMonth(createdAt);
      renderAll();
      showToast(`已记下 ¥${formatMoney(cents)}`, {
        actionLabel: "撤销",
        onAction: () => undoAddedRecord(record.id)
      });
    }

    if ("vibrate" in navigator) {
      try {
        navigator.vibrate(8);
      } catch {
        // Haptics are a small optional enhancement.
      }
    }
  }

  function undoAddedRecord(id) {
    const previousRecords = records;
    const nextRecords = records.filter((record) => record.id !== id);
    if (nextRecords.length === previousRecords.length) return;

    records = nextRecords;
    if (!persistRecords()) {
      records = previousRecords;
      showToast("撤销失败，请稍后再试");
      return;
    }

    renderAll();
    showToast("已撤销");
  }

  function handleDelete(id) {
    const record = records.find((item) => item.id === id);
    if (!record) return;

    const previousRecords = records;
    records = records.filter((item) => item.id !== id);

    if (!persistRecords()) {
      records = previousRecords;
      renderAll();
      showToast("删除失败，请稍后再试");
      return;
    }

    renderAll();
    showToast(`已删除 ¥${formatMoney(record.amountCents)}`, {
      actionLabel: "撤销",
      onAction: () => restoreDeletedRecord(record)
    });
  }

  function restoreDeletedRecord(record) {
    const previousRecords = records;
    records = [...records, record].sort(sortNewestFirst);

    if (!persistRecords()) {
      records = previousRecords;
      renderAll();
      showToast("恢复失败，请稍后再试");
      return;
    }

    renderAll();
    showToast("已恢复");
  }

  function normalizeNote(value) {
    return value.replace(/\s+/g, " ").trim().slice(0, MAX_NOTE_LENGTH);
  }

  function normalizeAmountInput(raw) {
    let integer = "";
    let decimal = "";
    let hasDot = false;

    for (const character of String(raw)) {
      if (character >= "0" && character <= "9") {
        if (!hasDot && integer.length < 7) {
          integer += character;
        } else if (hasDot && decimal.length < 2) {
          decimal += character;
        }
      } else if ((character === "." || character === "。") && !hasDot) {
        hasDot = true;
      }
    }

    integer = integer.replace(/^0+(?=\d)/, "");

    if (!hasDot) return integer;
    return `${integer || "0"}.${decimal}`;
  }

  function parseAmountToCents(raw) {
    const normalized = normalizeAmountInput(raw);
    if (!normalized || !normalized.includes(".")) {
      const whole = Number(normalized);
      return Number.isSafeInteger(whole) && whole > 0 ? whole * 100 : 0;
    }

    const [wholePart, decimalPart = ""] = normalized.split(".");
    const whole = Number(wholePart);
    const fraction = Number((decimalPart + "00").slice(0, 2));
    const cents = whole * 100 + fraction;

    if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
    return cents;
  }

  function showAmountError(message) {
    elements.amountError.textContent = message;
    elements.amountLine.classList.add("is-invalid");
    elements.amount.setAttribute("aria-invalid", "true");
  }

  function clearAmountError() {
    elements.amountError.textContent = "";
    elements.amountLine.classList.remove("is-invalid");
    elements.amount.removeAttribute("aria-invalid");
  }

  function setSelectedCategory(category) {
    const input = elements.form.querySelector(
      `input[name="category"][value="${category}"]`
    );
    if (input) input.checked = true;
  }

  /* Pointer / swipe interactions */

  function bindEvents() {
    elements.form.addEventListener("submit", handleSubmit);

    elements.prevMonth.addEventListener("click", () => shiftMonth(-1));
    elements.nextMonth.addEventListener("click", () => shiftMonth(1));
    elements.monthReturn.addEventListener("click", () => {
      jumpToCurrentMonth();
      renderAll();
    });

    elements.dayFilter.addEventListener("change", handleDayFilterChange);
    elements.dayClear.addEventListener("click", clearDayFilter);
    elements.backfillToggle.addEventListener("change", syncBackfillFields);
    elements.backdate.addEventListener("change", () => {
      updateBackfillTimeLimit();
      clearBackfillError();
    });
    elements.backtime.addEventListener("input", clearBackfillError);

    elements.amount.addEventListener("input", () => {
      const normalized = normalizeAmountInput(elements.amount.value);
      if (normalized !== elements.amount.value) {
        elements.amount.value = normalized;
      }
      clearAmountError();
    });

    elements.amount.addEventListener("blur", () => {
      const cents = parseAmountToCents(elements.amount.value);
      if (cents > 0) elements.amount.value = (cents / 100).toFixed(2);
    });

    elements.form.addEventListener("change", (event) => {
      const input = event.target.closest('input[name="category"]');
      if (!input || !CATEGORIES[input.value]) return;
      lastCategory = input.value;
      savePrefs();
    });

    elements.recordList.addEventListener("pointerdown", handlePointerDown);
    elements.recordList.addEventListener("pointermove", handlePointerMove);
    elements.recordList.addEventListener("pointerup", handlePointerUp);
    elements.recordList.addEventListener("pointercancel", handlePointerCancel);
    elements.recordList.addEventListener("click", handleRecordListClick);
    elements.recordList.addEventListener("focusin", handleRecordListFocusIn);
    elements.recordList.addEventListener("focusout", handleRecordListFocusOut);

    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!event.target.closest(".record")) closeOpenRecords();
      },
      true
    );

    window.addEventListener(
      "scroll",
      () => {
        if (!activeSwipe) closeOpenRecords();
      },
      { passive: true }
    );

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        const key = getDayKey(new Date());
        if (key !== lastDayKey) {
          updateDateLabels();
          renderAll();
        }
      }
    });

    window.addEventListener("storage", (event) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        records = readRecords();
        lastAddedId = null;
        renderAll();
      }
      if (event.key === PREFS_KEY && event.newValue) {
        const prefs = readPrefs();
        if (CATEGORIES[prefs.lastCategory]) {
          lastCategory = prefs.lastCategory;
          setSelectedCategory(lastCategory);
        }
      }
    });

    elements.toastAction.addEventListener("click", () => {
      const action = pendingToastAction;
      hideToast();
      if (action) action();
    });
  }

  function handlePointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;

    const body = event.target.closest(".record-body");
    if (!body) return;

    const record = body.closest(".record");
    if (!record) return;

    const wasOpen = record.classList.contains("is-open");
    activeSwipe = {
      pointerId: event.pointerId,
      record,
      body,
      startX: event.clientX,
      startY: event.clientY,
      startOffset: wasOpen ? -SWIPE_WIDTH : 0,
      currentOffset: wasOpen ? -SWIPE_WIDTH : 0,
      dragging: false,
      cancelled: false,
      wasOpen
    };

    try {
      body.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is not available in every embedded browser.
    }
  }

  function handlePointerMove(event) {
    const gesture = activeSwipe;
    if (!gesture || gesture.pointerId !== event.pointerId || gesture.cancelled) return;

    const deltaX = event.clientX - gesture.startX;
    const deltaY = event.clientY - gesture.startY;

    if (!gesture.dragging) {
      if (Math.abs(deltaX) < 7 && Math.abs(deltaY) < 7) return;
      if (Math.abs(deltaY) >= Math.abs(deltaX)) {
        gesture.cancelled = true;
        return;
      }

      gesture.dragging = true;
      gesture.body.classList.add("is-dragging");
      closeOpenRecords(gesture.record);
    }

    let offset = gesture.startOffset + deltaX;
    if (offset > 0) offset *= 0.18;
    if (offset < -SWIPE_WIDTH) {
      offset = -SWIPE_WIDTH + (offset + SWIPE_WIDTH) * 0.18;
    }
    offset = Math.max(-SWIPE_WIDTH - 8, Math.min(6, offset));

    gesture.currentOffset = offset;
    gesture.body.style.transform = `translateX(${offset}px)`;

    if (event.cancelable) event.preventDefault();
  }

  function handlePointerUp(event) {
    const gesture = activeSwipe;
    if (!gesture || gesture.pointerId !== event.pointerId) return;

    activeSwipe = null;
    releasePointerCapture(gesture.body, event.pointerId);
    suppressClickUntil = performance.now() + 250;

    if (gesture.dragging) {
      gesture.body.style.transform = "";
      gesture.body.classList.remove("is-dragging");
      if (gesture.currentOffset <= -SWIPE_WIDTH / 2) {
        openRecord(gesture.record);
      } else {
        closeRecord(gesture.record);
      }
      return;
    }

    if (gesture.cancelled) return;

    if (gesture.wasOpen) {
      closeRecord(gesture.record);
    } else {
      openRecord(gesture.record);
    }
  }

  function handlePointerCancel(event) {
    const gesture = activeSwipe;
    if (!gesture || gesture.pointerId !== event.pointerId) return;

    activeSwipe = null;
    releasePointerCapture(gesture.body, event.pointerId);
    gesture.body.style.transform = "";
    gesture.body.classList.remove("is-dragging");

    if (gesture.dragging || gesture.cancelled) {
      suppressClickUntil = performance.now() + 250;
    }

    if (gesture.wasOpen) {
      openRecord(gesture.record);
    } else {
      closeRecord(gesture.record);
    }
  }

  function releasePointerCapture(element, pointerId) {
    try {
      if (element.hasPointerCapture(pointerId)) {
        element.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore browsers that already released the pointer.
    }
  }

  function handleRecordListClick(event) {
    if (performance.now() < suppressClickUntil) return;

    const button = event.target.closest(".delete-button");
    if (!button) return;

    const record = button.closest(".record");
    if (record) handleDelete(record.dataset.id);
  }

  function handleRecordListFocusIn(event) {
    const button = event.target.closest(".delete-button");
    if (!button) return;
    const record = button.closest(".record");
    if (record) openRecord(record);
  }

  function handleRecordListFocusOut(event) {
    const button = event.target.closest(".delete-button");
    if (!button) return;
    const record = button.closest(".record");

    window.requestAnimationFrame(() => {
      if (record && !record.contains(document.activeElement)) {
        closeRecord(record);
      }
    });
  }

  function openRecord(record) {
    closeOpenRecords(record);
    record.classList.add("is-open");
  }

  function closeRecord(record) {
    record.classList.remove("is-open");
  }

  function closeOpenRecords(except) {
    elements.recordList.querySelectorAll(".record.is-open").forEach((record) => {
      if (record !== except) record.classList.remove("is-open");
    });
  }

  /* Toast */

  function showToast(message, options = {}) {
    const { actionLabel = "", onAction = null, duration = 4500 } = options;

    window.clearTimeout(toastTimer);
    toastTimer = 0;
    pendingToastAction = null;

    elements.toastMessage.textContent = message;

    if (actionLabel && typeof onAction === "function") {
      elements.toastAction.textContent = actionLabel;
      elements.toastAction.hidden = false;
      pendingToastAction = onAction;
    } else {
      elements.toastAction.hidden = true;
      elements.toastAction.textContent = "";
    }

    elements.toast.classList.add("is-visible");
    toastTimer = window.setTimeout(hideToast, duration);
  }

  function hideToast() {
    window.clearTimeout(toastTimer);
    toastTimer = 0;
    pendingToastAction = null;
    elements.toast.classList.remove("is-visible");
  }

  /* Helpers */

  function formatMoney(cents) {
    return moneyFormatter.format(cents / 100);
  }

  function formatRecordTime(date) {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfRecordDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const dayDifference = Math.round((startOfToday - startOfRecordDay) / 86_400_000);
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

    if (dayDifference === 0) return `今天 ${time}`;
    if (dayDifference === 1) return `昨天 ${time}`;
    if (date.getFullYear() === now.getFullYear()) {
      return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
    }
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
  }

  function isSameMonth(first, second) {
    return (
      first.getFullYear() === second.getFullYear() &&
      first.getMonth() === second.getMonth()
    );
  }

  function sortNewestFirst(first, second) {
    return getRecordDate(second) - getRecordDate(first);
  }

  function getRecordDate(record) {
    return new Date(record.occurredAt || record.createdAt);
  }

  function getDateKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function dateFromDateKey(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const date = new Date(year, month, day);

    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month ||
      date.getDate() !== day
    ) {
      return null;
    }

    return date;
  }

  function getTimeInputValue(date) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function getDayKey(date) {
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  function getMonthKey(date) {
    return `${date.getFullYear()}-${date.getMonth()}`;
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function makeId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function findRecordNode(id) {
    return Array.from(elements.recordList.querySelectorAll(".record")).find(
      (record) => record.dataset.id === id
    ) || null;
  }

  /* PWA */

  function registerServiceWorker() {
    if (
      !("serviceWorker" in navigator) ||
      !/^https?:$/.test(window.location.protocol)
    ) {
      return;
    }

    const register = () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // The app keeps working without an offline cache.
      });
    };

    if (document.readyState === "complete") {
      register();
    } else {
      window.addEventListener("load", register, { once: true });
    }
  }
})();

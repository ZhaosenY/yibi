import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const APP_URL = process.env.APP_URL || "http://127.0.0.1:8765/";
const DEBUG_URL = process.env.CDP_URL || "http://127.0.0.1:9223";
const OUT_DIR = path.resolve("artifacts");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const consoleErrors = [];

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const target = await waitForTarget();
  const cdp = await connect(target.webSocketDebuggerUrl);

  cdp.on("Runtime.exceptionThrown", (params) => {
    consoleErrors.push(params.exceptionDetails?.text || "Uncaught exception");
  });
  cdp.on("Log.entryAdded", (params) => {
    if (params.entry.level === "error") consoleErrors.push(params.entry.text);
  });
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error") {
      consoleErrors.push(
        params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ")
      );
    }
  });

  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Log.enable");
  await cdp.send("Network.enable");
  await cdp.send("Page.bringToFront");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
    screenWidth: 390,
    screenHeight: 844
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5
  });

  await cdp.send("Page.navigate", { url: APP_URL });
  await waitForReady(cdp);
  await evaluate(cdp, "localStorage.clear(); 1");
  await reload(cdp, true);

  const now = new Date();
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const currentMonthText = `${now.getFullYear()}年${now.getMonth() + 1}月`;
  const previousMonthText = `${previous.getFullYear()}年${previous.getMonth() + 1}月`;
  const previousMonthTitle = `${previous.getMonth() + 1}月流水`;
  const previousEmptyTitle = `${previous.getMonth() + 1}月没有记录`;
  const previousRecordDate = new Date(previous.getFullYear(), previous.getMonth(), 15);
  const todayKey = toDateKey(now);
  const emptyDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2);
  const backfillDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const futureDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const backfillKey = toDateKey(backfillDate);
  const backfillTitle = `${backfillDate.getMonth() + 1}月${backfillDate.getDate()}日流水`;
  const emptyTitle = `${emptyDate.getMonth() + 1}月${emptyDate.getDate()}日没有记录`;
  const backfillInCurrentMonth =
    backfillDate.getFullYear() === now.getFullYear() &&
    backfillDate.getMonth() === now.getMonth();

  const initial = await getState(cdp);
  check("初始空状态", initial.total === "¥0.00" && initial.count === 0 && initial.emptyVisible, initial);
  check(
    "默认显示本月且只能向过去翻",
    initial.summaryLabel === "本月支出" &&
      initial.monthLabel === currentMonthText &&
      initial.recordsTitle === "本月流水" &&
      initial.nextDisabled &&
      !initial.returnVisible,
    initial
  );

  await fillAmount(cdp, "0");
  await evaluate(cdp, 'document.querySelector("#entry-form").requestSubmit(); 1');
  await sleep(120);
  const invalid = await getState(cdp);
  check(
    "金额为 0 时提示且不保存",
    invalid.amountError.length > 0 && invalid.recordData.length === 0 && invalid.count === 0,
    { amountError: invalid.amountError, records: invalid.recordData.length }
  );

  await addExpense(cdp, "25.80", "food", "午饭 · 牛肉面");
  await addExpense(cdp, "12", "transport", "地铁");
  await addExpense(cdp, "99.90", "study", "参考书");
  await addExpense(cdp, "8.5", "daily", "纸巾");

  const filled = await getState(cdp);
  check(
    "四笔记录与本月合计",
    filled.total === "¥146.20" &&
      filled.count === 4 &&
      filled.monthCount === "4" &&
      filled.summaryLabel === "本月支出" &&
      filled.amounts.join(",") === "8.50,99.90,12.00,25.80",
    filled
  );
  check(
    "备注与分类正确",
    filled.notes.join("|") === "纸巾|参考书|地铁|午饭 · 牛肉面" &&
      filled.recordData.length === 4 &&
      filled.recordData[0].amountCents === 850 &&
      filled.recordData[0].category === "daily",
    filled.recordData
  );
  check("上次分类被记住", filled.selectedCategory === "daily", filled.selectedCategory);

  await sleep(4700);
  await screenshot(cdp, "yibi-mobile.png", true);

  await reload(cdp, true);
  const persisted = await getState(cdp);
  check(
    "刷新后数据保留",
    persisted.count === 4 &&
      persisted.total === "¥146.20" &&
      persisted.selectedCategory === "daily" &&
      persisted.notes[0] === "纸巾",
    persisted
  );

  const firstRect = await evaluate(
    cdp,
    `(() => {
      const record = document.querySelector("#record-list .record");
      record.scrollIntoView({ block: "center" });
      const rect = record.querySelector(".record-body").getBoundingClientRect();
      return { x: rect.left + rect.width * 0.72, y: rect.top + rect.height / 2 };
    })()`
  );
  await sleep(180);
  await dragLeft(cdp, firstRect.x, firstRect.y);
  await sleep(300);

  const afterSwipe = await getState(cdp);
  check(
    "左滑只露出删除，不误删",
    afterSwipe.openCount === 1 && afterSwipe.count === 4 && afterSwipe.total === "¥146.20",
    { openCount: afterSwipe.openCount, count: afterSwipe.count }
  );

  await evaluate(cdp, 'document.querySelector("#record-list .record.is-open .delete-button").click(); 1');
  await sleep(250);
  const afterDelete = await getState(cdp);
  check(
    "删除一笔并出现撤销",
    afterDelete.count === 3 &&
      afterDelete.total === "¥137.70" &&
      afterDelete.toastVisible &&
      afterDelete.toastAction === "撤销",
    { count: afterDelete.count, total: afterDelete.total, toast: afterDelete.toastAction }
  );

  await evaluate(cdp, 'document.querySelector("#toast-action").click(); 1');
  await sleep(300);
  const afterUndo = await getState(cdp);
  check(
    "撤销删除后恢复",
    afterUndo.count === 4 && afterUndo.total === "¥146.20",
    { count: afterUndo.count, total: afterUndo.total }
  );

  await clickSelector(cdp, "#prev-month");
  const previousEmpty = await getState(cdp);
  check(
    "翻到空月份显示空状态",
    previousEmpty.count === 0 &&
      previousEmpty.total === "¥0.00" &&
      previousEmpty.monthCount === "0" &&
      previousEmpty.recordCountLabel === "0 笔" &&
      previousEmpty.summaryLabel === "当月支出" &&
      previousEmpty.monthLabel === previousMonthText &&
      previousEmpty.recordsTitle === previousMonthTitle &&
      previousEmpty.emptyTitle === previousEmptyTitle &&
      previousEmpty.emptyVisible &&
      !previousEmpty.nextDisabled &&
      previousEmpty.returnVisible,
    previousEmpty
  );

  await clickSelector(cdp, "#next-month");
  const backToCurrent = await getState(cdp);
  check(
    "从空月份回到本月",
    backToCurrent.count === 4 &&
      backToCurrent.total === "¥146.20" &&
      backToCurrent.monthLabel === currentMonthText &&
      backToCurrent.nextDisabled &&
      !backToCurrent.returnVisible,
    backToCurrent
  );

  await clickSelector(cdp, "#prev-month");
  await addExpense(cdp, "5", "food", "跨月新增");
  const afterHistoricalAdd = await getState(cdp);
  check(
    "历史月份记账自动回到本月",
    afterHistoricalAdd.count === 5 &&
      afterHistoricalAdd.total === "¥151.20" &&
      afterHistoricalAdd.monthCount === "5" &&
      afterHistoricalAdd.monthLabel === currentMonthText &&
      afterHistoricalAdd.summaryLabel === "本月支出" &&
      afterHistoricalAdd.notes[0] === "跨月新增" &&
      afterHistoricalAdd.nextDisabled,
    afterHistoricalAdd
  );

  await evaluate(
    cdp,
    `(() => {
      const records = JSON.parse(localStorage.getItem("yibi.records.v1") || "[]");
      const date = new Date();
      date.setMonth(date.getMonth() - 1);
      date.setDate(15);
      date.setHours(12, 0, 0, 0);
      records.push({
        id: "old-month-test",
        amountCents: 5000,
        category: "food",
        note: "上个月",
        createdAt: date.toISOString()
      });
      localStorage.setItem("yibi.records.v1", JSON.stringify(records));
      return records.length;
    })()`
  );
  await reload(cdp, true);
  const currentWithOld = await getState(cdp);
  check(
    "往月记录不显示在本月",
    currentWithOld.count === 5 &&
      currentWithOld.total === "¥151.20" &&
      currentWithOld.monthCount === "5" &&
      !currentWithOld.notes.includes("上个月"),
    {
      count: currentWithOld.count,
      total: currentWithOld.total,
      monthCount: currentWithOld.monthCount,
      notes: currentWithOld.notes
    }
  );

  await clickSelector(cdp, "#prev-month");
  const oldMonth = await getState(cdp);
  check(
    "翻到上月只显示上月记录",
    oldMonth.count === 1 &&
      oldMonth.total === "¥50.00" &&
      oldMonth.monthCount === "1" &&
      oldMonth.monthLabel === previousMonthText &&
      oldMonth.recordsTitle === previousMonthTitle &&
      oldMonth.summaryLabel === "当月支出" &&
      oldMonth.notes[0] === "上个月" &&
      !oldMonth.emptyVisible &&
      !oldMonth.nextDisabled &&
      oldMonth.returnVisible,
    oldMonth
  );

  await setInputValue(cdp, "#day-filter", toDateKey(previousRecordDate), "change");
  const oldDay = await getState(cdp);
  check(
    "旧记录无 occurredAt 仍可按天查看",
    oldDay.dayValue === toDateKey(previousRecordDate) &&
      oldDay.count === 1 &&
      oldDay.notes[0] === "上个月" &&
      oldDay.backfillBadges.length === 0 &&
      oldDay.dayTotal === "合计 ¥50.00",
    oldDay
  );

  await clickSelector(cdp, "#month-return");
  const returnedCurrent = await getState(cdp);
  check(
    "回到本月按钮可用",
    returnedCurrent.count === 5 &&
      returnedCurrent.total === "¥151.20" &&
      returnedCurrent.monthLabel === currentMonthText &&
      returnedCurrent.nextDisabled &&
      !returnedCurrent.returnVisible,
    returnedCurrent
  );

  await evaluate(
    cdp,
    `(() => {
      const records = JSON.parse(localStorage.getItem("yibi.records.v1") || "[]");
      localStorage.setItem(
        "yibi.records.v1",
        JSON.stringify(records.filter((record) => record.id !== "old-month-test"))
      );
      return 1;
    })()`
  );
  await reload(cdp, true);

  await setInputValue(cdp, "#day-filter", todayKey, "change");
  const todayView = await getState(cdp);
  check(
    "按天查看：只显示选中日期",
    todayView.dayValue === todayKey &&
      todayView.count === 5 &&
      todayView.dayTotal === "合计 ¥151.20" &&
      todayView.dayClearVisible &&
      todayView.recordsTitle === `${now.getMonth() + 1}月${now.getDate()}日流水` &&
      todayView.total === "¥151.20",
    todayView
  );

  await setInputValue(cdp, "#day-filter", toDateKey(emptyDate), "change");
  const emptyDay = await getState(cdp);
  check(
    "按天查看：空日期显示提示",
    emptyDay.dayValue === toDateKey(emptyDate) &&
      emptyDay.count === 0 &&
      emptyDay.dayTotal === "合计 ¥0.00" &&
      emptyDay.dayClearVisible &&
      emptyDay.emptyVisible &&
      emptyDay.recordsTitle === `${emptyDate.getMonth() + 1}月${emptyDate.getDate()}日流水` &&
      emptyDay.emptyTitle === emptyTitle,
    emptyDay
  );

  await clickSelector(cdp, "#backfill-toggle");
  const dayBackfillDefaults = await getState(cdp);
  check(
    "按天查看时补记默认选中该日",
    dayBackfillDefaults.backfillChecked &&
      dayBackfillDefaults.backfillFieldsVisible &&
      dayBackfillDefaults.backdateValue === toDateKey(emptyDate),
    dayBackfillDefaults
  );
  await clickSelector(cdp, "#backfill-toggle");

  await setInputValue(cdp, "#day-filter", todayKey, "change");
  await clickSelector(cdp, "#day-clear");
  const clearedDay = await getState(cdp);
  check(
    "整月清除日期筛选",
    clearedDay.dayValue === "" &&
      !clearedDay.dayClearVisible &&
      clearedDay.dayTotal === "" &&
      clearedDay.count === 5 &&
      clearedDay.recordsTitle === "本月流水",
    clearedDay
  );

  await clickSelector(cdp, "#backfill-toggle");
  const backfillToggle = await getState(cdp);
  check(
    "补记开关显示日期与时间",
    backfillToggle.backfillChecked &&
      backfillToggle.backfillFieldsVisible &&
      backfillToggle.backdateValue === todayKey &&
      backfillToggle.backdateMax === todayKey &&
      /^\d{2}:\d{2}$/.test(backfillToggle.backtimeValue) &&
      backfillToggle.notePlaceholder.includes("补记原因"),
    backfillToggle
  );

  await addBackfill(cdp, "33.30", "study", "补记测试", backfillKey, "12:34");
  const backfillView = await getState(cdp);
  const backfillRecord = backfillView.recordData.find((record) => record.note === "补记测试");
  check(
    "补记保存到指定日期并明确标记",
    backfillView.dayValue === backfillKey &&
      backfillView.count === 1 &&
      backfillView.dayTotal === "合计 ¥33.30" &&
      backfillView.recordsTitle === backfillTitle &&
      backfillView.backfillBadges.join(",") === "补记" &&
      backfillView.toastMessage === "已补记 ¥33.30" &&
      backfillRecord &&
      backfillRecord.backfilled === true &&
      toDateKey(new Date(backfillRecord.occurredAt)) === backfillKey &&
      toDateKey(new Date(backfillRecord.createdAt)) === todayKey &&
      backfillView.monthLabel ===
        `${backfillDate.getFullYear()}年${backfillDate.getMonth() + 1}月` &&
      backfillView.total === (backfillInCurrentMonth ? "¥184.50" : "¥33.30") &&
      backfillView.summaryLabel === (backfillInCurrentMonth ? "本月支出" : "当月支出"),
    backfillView
  );

  await sleep(2400);
  await evaluate(cdp, 'document.querySelector("#toast").classList.remove("is-visible"); 1');
  await sleep(300);
  await screenshot(cdp, "yibi-day.png", true);

  await clickSelector(cdp, "#backfill-toggle");
  await setInputValue(cdp, "#backdate", toDateKey(futureDate), "change");
  await setInputValue(cdp, "#backtime", "00:00", "input");
  await setInputValue(cdp, "#amount", "1", "input");
  await evaluate(cdp, 'document.querySelector("#entry-form").requestSubmit(); 1');
  await sleep(180);
  const futureBackfill = await getState(cdp);
  check(
    "补记拒绝未来时间",
    futureBackfill.backfillError === "补记时间不能晚于现在" &&
      futureBackfill.recordData.filter((record) => record.note === "补记测试").length === 1 &&
      futureBackfill.count === 1,
    futureBackfill
  );

  await evaluate(
    cdp,
    `(() => {
      const records = JSON.parse(localStorage.getItem("yibi.records.v1") || "[]");
      localStorage.setItem(
        "yibi.records.v1",
        JSON.stringify(records.filter((record) => record.note !== "补记测试"))
      );
      return 1;
    })()`
  );
  await reload(cdp, true);
  const afterFeatureTests = await getState(cdp);
  check(
    "补记测试数据已清理",
    afterFeatureTests.count === 5 &&
      afterFeatureTests.total === "¥151.20" &&
      afterFeatureTests.dayValue === "" &&
      !afterFeatureTests.backfillChecked,
    afterFeatureTests
  );

  const swState = await evaluate(
    cdp,
    `(async () => {
      if (!("serviceWorker" in navigator)) return { supported: false };
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 5000))
      ]);
      const cacheNames = await caches.keys();
      return {
        supported: true,
        controlled: Boolean(navigator.serviceWorker.controller),
        active: Boolean(registration && registration.active),
        scope: registration?.scope || "",
        cacheNames
      };
    })()`
  );
  check(
    "离线缓存已安装",
    swState.supported && swState.active && swState.cacheNames.includes("yibi-shell-v3"),
    swState
  );

  const errorsBeforeOffline = consoleErrors.length;
  await cdp.send("Network.clearBrowserCache");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0
  });
  await reload(cdp, false);
  const offline = await getState(cdp);
  check(
    "断网后仍可使用",
    offline.count === 5 && offline.total === "¥151.20" && offline.stylesLoaded,
    {
      count: offline.count,
      total: offline.total,
      stylesLoaded: offline.stylesLoaded,
      controlledBeforeOffline: swState.controlled
    }
  );
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1
  });
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  consoleErrors.splice(errorsBeforeOffline);

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1200,
    screenHeight: 900
  });
  await reload(cdp, true);
  const desktop = await getState(cdp);
  check(
    "桌面布局无横向溢出",
    desktop.count === 5 &&
      desktop.total === "¥151.20" &&
      desktop.pageWidth <= 620 &&
      desktop.scrollWidth <= 1200,
    { pageWidth: desktop.pageWidth, scrollWidth: desktop.scrollWidth }
  );
  await screenshot(cdp, "yibi-desktop.png", false);

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 800,
    deviceScaleFactor: 1,
    mobile: true,
    screenWidth: 360,
    screenHeight: 800
  });
  await reload(cdp, true);
  const narrow = await getState(cdp);
  check(
    "360px 窄屏无横向溢出",
    narrow.count === 5 &&
      narrow.pageWidth <= 360 &&
      narrow.scrollWidth <= 360 &&
      narrow.stylesLoaded,
    { pageWidth: narrow.pageWidth, scrollWidth: narrow.scrollWidth }
  );

  await clickSelector(cdp, "#backfill-toggle");
  const narrowBackfill = await getState(cdp);
  check(
    "360px 补记字段无横向溢出",
    narrowBackfill.backfillFieldsVisible && narrowBackfill.scrollWidth <= 360,
    { pageWidth: narrowBackfill.pageWidth, scrollWidth: narrowBackfill.scrollWidth }
  );

  const errorsAfterAll = consoleErrors.filter(
    (message) => !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/i.test(message)
  );
  check("没有脚本或控制台错误", errorsAfterAll.length === 0, errorsAfterAll);

  await cdp.close();

  const failed = results.filter((result) => !result.pass);
  console.log(JSON.stringify({ results, failed: failed.length, consoleErrors: errorsAfterAll }, null, 2));
  if (failed.length > 0) process.exitCode = 1;
}

function check(name, pass, detail) {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}`);
}

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${DEBUG_URL}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page");
      if (page) return page;
    } catch {
      // Chrome is still starting.
    }
    await sleep(250);
  }
  throw new Error("Chrome debugging target did not appear");
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    const listeners = new Map();
    let nextId = 1;

    socket.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          const id = nextId;
          nextId += 1;
          socket.send(JSON.stringify({ id, method, params }));
          return new Promise((resolveRequest, rejectRequest) => {
            pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
            setTimeout(() => {
              if (pending.has(id)) {
                pending.delete(id);
                rejectRequest(new Error(`CDP timeout: ${method}`));
              }
            }, 15000);
          });
        },
        on(method, handler) {
          if (!listeners.has(method)) listeners.set(method, new Set());
          listeners.get(method).add(handler);
        },
        close() {
          socket.close();
        }
      });
    });

    socket.addEventListener("error", () => reject(new Error("CDP websocket failed")));
    socket.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }

      if (message.id && pending.has(message.id)) {
        const request = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
        return;
      }

      if (message.method) {
        for (const handler of listeners.get(message.method) || []) {
          handler(message.params);
        }
      }
    });

    socket.addEventListener("close", () => {
      for (const request of pending.values()) request.reject(new Error("CDP socket closed"));
      pending.clear();
    });
  });
}

async function evaluate(cdp, expression) {
  const response = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });

  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description || response.exceptionDetails.text
    );
  }
  return response.result.value;
}

async function waitForReady(cdp) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const ready = await evaluate(
        cdp,
        'document.readyState === "complete" && Boolean(document.querySelector("#entry-form"))'
      );
      if (ready) return;
    } catch {
      // The execution context is replaced while navigating.
    }
    await sleep(100);
  }
  throw new Error("Page did not become ready");
}

async function reload(cdp, ignoreCache) {
  const token = `nav_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  let tokenSet = false;

  try {
    await evaluate(cdp, `window.__navigationToken = ${JSON.stringify(token)}; true`);
    tokenSet = true;
  } catch {
    // The old document may already be gone.
  }

  await cdp.send("Page.reload", { ignoreCache });
  await waitForReady(cdp);

  if (tokenSet) {
    await waitFor(async () => {
      try {
        return await evaluate(
          cdp,
          `window.__navigationToken !== ${JSON.stringify(token)}`
        );
      } catch {
        return false;
      }
    }, 8000);
  }

  await sleep(300);
}

async function waitFor(predicate, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await sleep(100);
  }
  throw new Error("Timed out waiting for page state");
}

async function getState(cdp) {
  return evaluate(
    cdp,
    `(() => {
      const records = JSON.parse(localStorage.getItem("yibi.records.v1") || "[]");
      const nodes = Array.from(document.querySelectorAll("#record-list .record"));
      const amountText = (node) =>
        node.querySelector(".record-amount").textContent.replace(/[−¥,\\s]/g, "");
      return {
        total: document.querySelector("#month-total").textContent.trim(),
        monthCount: document.querySelector("#month-count").textContent.trim(),
        monthLabel: document.querySelector("#month-label").textContent.trim(),
        summaryLabel: document.querySelector("#summary-label").textContent.trim(),
        recordsTitle: document.querySelector("#records-title").textContent.trim(),
        emptyTitle: document.querySelector("#empty-title").textContent.trim(),
        dayValue: document.querySelector("#day-filter").value,
        dayTotal: document.querySelector("#day-total").textContent.trim(),
        dayClearVisible: !document.querySelector("#day-clear").hidden,
        backfillChecked: document.querySelector("#backfill-toggle").checked,
        backfillFieldsVisible: !document.querySelector("#backfill-fields").hidden,
        backfillError: document.querySelector("#backfill-error").textContent.trim(),
        backdateValue: document.querySelector("#backdate").value,
        backtimeValue: document.querySelector("#backtime").value,
        backdateMax: document.querySelector("#backdate").max,
        notePlaceholder: document.querySelector("#note").placeholder,
        backfillBadges: Array.from(document.querySelectorAll(".record-backfill")).map(
          (node) => node.textContent.trim()
        ),
        recordTimes: nodes.map(
          (node) => node.querySelector(".record-time")?.textContent.trim() || ""
        ),
        prevDisabled: document.querySelector("#prev-month").disabled,
        nextDisabled: document.querySelector("#next-month").disabled,
        returnVisible: !document.querySelector("#month-return").hidden,
        recordCountLabel: document.querySelector("#record-count").textContent.trim(),
        count: nodes.length,
        amounts: nodes.map(amountText),
        notes: nodes.map((node) => node.querySelector(".record-note")?.textContent || ""),
        openCount: nodes.filter((node) => node.classList.contains("is-open")).length,
        emptyVisible: !document.querySelector("#empty-state").hidden,
        amountError: document.querySelector("#amount-error").textContent.trim(),
        selectedCategory: document.querySelector('input[name="category"]:checked')?.value || "",
        toastVisible: document.querySelector("#toast").classList.contains("is-visible"),
        toastAction: document.querySelector("#toast-action").textContent.trim(),
        toastMessage: document.querySelector("#toast-message").textContent.trim(),
        recordData: records,
        pageWidth: document.querySelector(".page").getBoundingClientRect().width,
        scrollWidth: document.documentElement.scrollWidth,
        stylesLoaded:
          getComputedStyle(document.body).backgroundColor === "rgb(244, 242, 235)" &&
          document.styleSheets.length > 0
      };
    })()`
  );
}

async function fillAmount(cdp, value) {
  await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector("#amount");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return input.value;
    })()`
  );
}

async function clickSelector(cdp, selector) {
  await evaluate(
    cdp,
    `(() => {
      const target = document.querySelector(${JSON.stringify(selector)});
      if (!target) throw new Error("Missing selector: ${selector}");
      target.click();
      return true;
    })()`
  );
  await sleep(150);
}

async function addExpense(cdp, amount, category, note) {
  await evaluate(
    cdp,
    `(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      const amountInput = document.querySelector("#amount");
      const noteInput = document.querySelector("#note");
      setter.call(amountInput, ${JSON.stringify(amount)});
      amountInput.dispatchEvent(new Event("input", { bubbles: true }));
      setter.call(noteInput, ${JSON.stringify(note)});
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
      const radio = document.querySelector('input[name="category"][value="${category}"]');
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector("#entry-form").requestSubmit();
      return true;
    })()`
  );
  await sleep(230);
}

async function setInputValue(cdp, selector, value, eventName = "input") {
  await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("Missing selector: ${selector}");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true }));
      return input.value;
    })()`
  );
  await sleep(80);
}

async function addBackfill(cdp, amount, category, note, dateKey, timeValue) {
  const checked = await evaluate(cdp, 'document.querySelector("#backfill-toggle").checked');
  if (!checked) await clickSelector(cdp, "#backfill-toggle");
  await setInputValue(cdp, "#backdate", dateKey, "change");
  await setInputValue(cdp, "#backtime", timeValue, "input");
  await setInputValue(cdp, "#amount", amount, "input");
  await setInputValue(cdp, "#note", note, "input");
  await evaluate(
    cdp,
    `(() => {
      const radio = document.querySelector('input[name="category"][value="${category}"]');
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector("#entry-form").requestSubmit();
      return true;
    })()`
  );
  await sleep(280);
}

function toDateKey(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function dragLeft(cdp, x, y) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }]
  });

  for (let step = 1; step <= 9; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x - (96 / 9) * step, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }]
    });
    await sleep(18);
  }

  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  let opened = 0;
  try {
    opened = await evaluate(
      cdp,
      'document.querySelectorAll("#record-list .record.is-open").length'
    );
  } catch {
    // Fall through to the mouse gesture.
  }

  if (opened > 0) return;

  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1
  });
  for (let step = 1; step <= 9; step += 1) {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: x - (96 / 9) * step,
      y,
      button: "left",
      buttons: 1
    });
    await sleep(18);
  }
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x - 96,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1
  });
}

async function screenshot(cdp, name, fullPage) {
  try {
    await evaluate(cdp, "window.scrollTo(0, 0); 1");
    await sleep(100);
  } catch {
    // Screenshot should still be attempted if scrolling fails.
  }

  let clip;
  if (fullPage) {
    const metrics = await cdp.send("Page.getLayoutMetrics");
    const content = metrics.cssContentSize;
    clip = {
      x: 0,
      y: 0,
      width: Math.ceil(content.width),
      height: Math.min(Math.ceil(content.height), 2200),
      scale: 1
    };
  }

  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: Boolean(fullPage),
    ...(clip ? { clip } : {})
  });
  const file = path.join(OUT_DIR, name);
  await writeFile(file, Buffer.from(shot.data, "base64"));
  console.log(`SCREENSHOT ${file}`);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});

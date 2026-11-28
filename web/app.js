import {
  OFFICIAL_CATEGORIES,
  addTransaction,
  clearAllDeviceData,
  computeReports,
  computeStatsAndInsightsInput,
  deleteBudget,
  deleteTransaction,
  exportAllDataJson,
  filterTransactions,
  getBudgetsWithSpent,
  getSettings,
  getTransactions,
  importAllDataJson,
  initDb,
  setBudgetLimit,
  setSetting,
  updateTransaction,
} from "/db.js";

const state = {
  view: "dashboard",
  settings: null,
  swReg: null,
  deferredInstallPrompt: null,
  charts: { category: null, payment: null, trend: null },
  editingTx: null,
};

const VIEW_META = {
  dashboard: ["Dashboard", "Your private expenses stay on this device"],
  entry: ["Add Expense", "Log manually, paste bank SMS, scan receipt, or import CSV"],
  reports: ["Reports & Analytics", "Interactive breakdowns from your local database"],
  search: ["Natural Language Search", "Filter your expenses in plain English"],
  insights: ["AI Insights", "Monthly budget tracking and spending observations"],
  budgets: ["Category Budgets", "Set monthly limits and trigger threshold alerts"],
  settings: ["Settings", "API key, preferences, notifications, and data backup"],
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove("show"), 3200);
}

function money(val) {
  const cur = state.settings?.currency || "₹";
  return `${cur}${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function apiHeaders() {
  const headers = { "Content-Type": "application/json" };
  const key = state.settings?.gemini_api_key?.trim();
  if (key) headers["x-gemini-api-key"] = key;
  return headers;
}

async function apiPost(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: apiHeaders(),
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function updateAiBadge() {
  const pill = $("ai-status-pill");
  const hasKey = Boolean(state.settings?.gemini_api_key?.trim());
  if (hasKey) {
    pill.classList.remove("local");
    pill.innerHTML = `<i class="fas fa-sparkles"></i> <span>Gemini AI Key Set</span>`;
  } else {
    pill.classList.add("local");
    pill.innerHTML = `<i class="fas fa-microchip"></i> <span>Offline Rules Engine</span>`;
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "light" ? "light" : "dark");
}

// --- Notifications & Service Worker ---
async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    state.swReg = await navigator.serviceWorker.register("/sw.js");
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "NOTIFICATION_ACTION") {
        if (event.data.action === "budgets") switchView("budgets");
        else if (event.data.action === "add") switchView("entry");
      }
    });
  } catch {
    // SW unsupported or blocked
  }
}

function updateNotificationUI() {
  const banner = $("notif-banner");
  const label = $("notif-perm-label");
  if (!("Notification" in window)) {
    banner.style.display = "none";
    if (label) label.textContent = "Notifications not supported in this browser";
    return;
  }

  const perm = Notification.permission;
  if (label) label.textContent = `Status: ${perm}`;
  banner.style.display =
    perm === "default" && !state.settings?.notif_prompt_dismissed ? "flex" : "none";
}

async function requestNotificationPermission() {
  if (!("Notification" in window)) {
    showToast("Notifications are not supported in this browser.");
    return false;
  }
  const perm = await Notification.requestPermission();
  updateNotificationUI();
  if (perm === "granted") {
    await sendBrowserNotification("ExpenseIQ Notifications Enabled", {
      body: "You'll now receive alerts when budgets cross 75%, 90%, or 100%.",
      tag: "expenseiq-welcome",
    });
    return true;
  }
  showToast(`Notification permission: ${perm}`);
  return false;
}

async function sendBrowserNotification(title, options = {}) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const payload = {
    icon: "/icon.svg",
    badge: "/icon.svg",
    ...options,
  };
  if (state.swReg?.showNotification) {
    await state.swReg.showNotification(title, payload);
  } else {
    new Notification(title, payload);
  }
}

async function checkBudgetThresholdAlerts(affectedCategories) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const budgets = await getBudgetsWithSpent();
  for (const b of budgets) {
    if (!affectedCategories.has(b.category) || b.amount_limit <= 0) continue;
    const pct = (b.spent_amount / b.amount_limit) * 100;
    if (pct >= 100) {
      await sendBrowserNotification(`Budget Exceeded: ${b.category}`, {
        body: `Spent ${money(b.spent_amount)} of ${money(b.amount_limit)} (${Math.round(pct)}%).`,
        tag: `budget-${b.category}`,
        actions: [{ action: "budgets", title: "View Budgets" }],
      });
    } else if (pct >= 90) {
      await sendBrowserNotification(`90% Budget Warning: ${b.category}`, {
        body: `Only ${money(b.amount_limit - b.spent_amount)} left this month.`,
        tag: `budget-${b.category}`,
      });
    } else if (pct >= 75) {
      await sendBrowserNotification(`75% Budget Alert: ${b.category}`, {
        body: `Used ${money(b.spent_amount)} of ${money(b.amount_limit)}.`,
        tag: `budget-${b.category}`,
      });
    }
  }
}

// --- Navigation ---
async function switchView(viewId) {
  state.view = viewId;
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.querySelectorAll(".nav-btn, .mobile-nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === viewId);
  });

  const target = $(`view-${viewId}`);
  if (target) target.classList.add("active");

  const [title, sub] = VIEW_META[viewId] || ["ExpenseIQ", ""];
  $("page-title").textContent = title;
  $("page-subtitle").textContent = sub;

  if (viewId === "dashboard") await renderDashboard();
  else if (viewId === "reports") await renderReports();
  else if (viewId === "insights") await renderInsights();
  else if (viewId === "budgets") await renderBudgetsManager();
  else if (viewId === "settings") await renderSettings();
}

// --- Renderers ---
function renderTransactionRows(container, txns, emptyMessage) {
  if (!txns.length) {
    container.innerHTML = `<div style="text-align:center; padding:26px; color:var(--text-muted); font-size:13px;">${escapeHtml(emptyMessage)}</div>`;
    return;
  }

  container.innerHTML = txns
    .map((tx) => {
      const cat = tx.items?.[0]?.category || "Miscellaneous";
      const itemCount = tx.items?.length || 0;
      return `
        <div class="tx-row" data-tx-id="${tx.id}">
          <div class="tx-left">
            <div class="tx-icon"><i class="fas fa-receipt"></i></div>
            <div class="tx-meta">
              <div class="tx-merchant">${escapeHtml(tx.merchant)}</div>
              <div class="tx-sub">${escapeHtml(cat)} • ${escapeHtml(tx.payment_mode)} • ${escapeHtml(tx.date)} (${itemCount} item${itemCount === 1 ? "" : "s"})</div>
            </div>
          </div>
          <div class="tx-right">
            <div class="tx-amount">${escapeHtml(money(tx.amount))}</div>
            <i class="fas fa-chevron-right" style="color:var(--text-muted); font-size:12px;"></i>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".tx-row").forEach((row) => {
    row.addEventListener("click", () => openTxModal(Number(row.dataset.txId)));
  });
}

async function renderDashboard() {
  const [statsBundle, budgets, txns] = await Promise.all([
    computeStatsAndInsightsInput(),
    getBudgetsWithSpent(),
    getTransactions(),
  ]);

  $("dash-month").textContent = money(statsBundle.dashboard_stats.month_spending);
  $("dash-today").textContent = money(statsBundle.dashboard_stats.today_spending);
  $("dash-week").textContent = money(statsBundle.dashboard_stats.week_spending);
  $("dash-count").textContent = String(statsBundle.dashboard_stats.total_transactions);

  const activeBudgets = budgets.filter((b) => b.amount_limit > 0).slice(0, 4);
  const budgetsEl = $("dash-budgets");
  if (!activeBudgets.length) {
    budgetsEl.innerHTML = `<div style="color:var(--text-muted); font-size:13px;">No budgets configured.</div>`;
  } else {
    budgetsEl.innerHTML = activeBudgets
      .map((b) => {
        const pct = b.amount_limit > 0 ? (b.spent_amount / b.amount_limit) * 100 : 0;
        const cls = pct >= 100 ? "danger" : pct >= 75 ? "warning" : "";
        return `
          <div class="budget-row">
            <div class="budget-top">
              <span>${escapeHtml(b.category)}</span>
              <span>${escapeHtml(money(b.spent_amount))} / ${escapeHtml(money(b.amount_limit))}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${cls}" style="width:${Math.min(pct, 100)}%"></div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  renderTransactionRows(
    $("dash-transactions"),
    txns.slice(0, 8),
    "No expenses yet. Tap Manual Entry, Paste Bank SMS, Scan Receipt, or Import CSV above."
  );
}

async function renderReports() {
  const period = $("reports-period").value;
  const data = await computeReports(period);

  if (state.charts.category) state.charts.category.destroy();
  state.charts.category = new Chart($("chart-categories").getContext("2d"), {
    type: "doughnut",
    data: {
      labels: data.category_shares.map((c) => c.category),
      datasets: [
        {
          data: data.category_shares.map((c) => c.spent),
          backgroundColor: [
            "#10b981", "#3b82f6", "#f59e0b", "#ef4444", "#8b5cf6",
            "#ec4899", "#06b6d4", "#84cc16", "#f97316", "#64748b",
          ],
          borderWidth: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "right", labels: { color: "#94a3b8", boxWidth: 12 } } },
    },
  });

  if (state.charts.payment) state.charts.payment.destroy();
  state.charts.payment = new Chart($("chart-payments").getContext("2d"), {
    type: "bar",
    data: {
      labels: data.payment_shares.map((p) => p.payment_mode),
      datasets: [{ data: data.payment_shares.map((p) => p.spent), backgroundColor: "#10b981", borderRadius: 8 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: "#94a3b8" } },
        y: { grid: { color: "rgba(148,163,184,0.15)" }, ticks: { color: "#94a3b8" } },
      },
    },
  });

  if (state.charts.trend) state.charts.trend.destroy();
  state.charts.trend = new Chart($("chart-trend").getContext("2d"), {
    type: "line",
    data: {
      labels: data.monthly_trend.map((m) => m.month),
      datasets: [
        {
          data: data.monthly_trend.map((m) => m.spent),
          borderColor: "#10b981",
          backgroundColor: "rgba(16,185,129,0.14)",
          fill: true,
          tension: 0.35,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: "#94a3b8" } },
        y: { grid: { color: "rgba(148,163,184,0.15)" }, ticks: { color: "#94a3b8" } },
      },
    },
  });
}

async function renderInsights() {
  const bundle = await computeStatsAndInsightsInput();
  let insights = [];
  let aiMode = "local";

  try {
    const res = await apiPost("/api/insights", {
      insights_data: bundle.insights_data,
      currency: state.settings?.currency || "₹",
    });
    insights = res.insights || [];
    aiMode = res.ai_mode || "local";
  } catch {
    insights = ["Could not load remote insights; add expenses to view local comparisons."];
  }

  $("insights-list").innerHTML = insights
    .map(
      (txt) => `
      <div class="insight-card">
        <i class="fas fa-lightbulb" style="color:var(--emerald-500); margin-top:3px;"></i>
        <div>${escapeHtml(txt)}</div>
      </div>`
    )
    .join("") +
    `<div style="font-size:11px; color:var(--text-muted); margin-top:6px;">Generated via: ${aiMode === "gemini" ? "Your Gemini API Key" : "Local Rules Engine"}</div>`;

  const s = bundle.statistics;
  const cards = [
    ["Most Purchased Item", s.most_purchased_item],
    ["Most Expensive Item", s.most_expensive_item],
    ["Top Merchant", s.most_visited_merchant],
    ["Avg Daily Spend", money(s.avg_daily_spend)],
    ["Avg Weekly Spend", money(s.avg_weekly_spend)],
    ["Highest Spend Day", s.highest_spending_day],
    ["Highest Spend Month", s.highest_spending_month],
    ["Est. Monthly Savings", money(s.monthly_savings_estimate)],
  ];
  $("insights-stats").innerHTML = cards
    .map(
      ([label, val]) => `
      <div class="stat-box">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(val)}</strong>
      </div>`
    )
    .join("");
}

async function renderBudgetsManager() {
  const budgets = await getBudgetsWithSpent();
  const select = $("new-budget-cat");
  select.innerHTML = OFFICIAL_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`
  ).join("");

  const container = $("budgets-manager-list");
  container.innerHTML = budgets
    .map((b) => {
      const pct = b.amount_limit > 0 ? (b.spent_amount / b.amount_limit) * 100 : 0;
      const cls = pct >= 100 ? "danger" : pct >= 75 ? "warning" : "";
      return `
        <div class="budget-row">
          <div class="budget-top" style="align-items:center; gap:10px; flex-wrap:wrap;">
            <span>${escapeHtml(b.category)} <small style="color:var(--text-muted);">(Spent ${escapeHtml(money(b.spent_amount))})</small></span>
            <div style="display:flex; gap:8px; align-items:center;">
              <input type="number" min="0" step="100" class="form-control budget-input" data-cat="${escapeHtml(b.category)}" value="${b.amount_limit}" style="width:120px; padding:6px 10px;" />
              <button class="btn btn-outline btn-sm btn-save-budget" data-cat="${escapeHtml(b.category)}">Save</button>
              <button class="btn btn-danger btn-sm btn-del-budget" data-cat="${escapeHtml(b.category)}"><i class="fas fa-trash"></i></button>
            </div>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${cls}" style="width:${Math.min(pct, 100)}%"></div>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".btn-save-budget").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cat = btn.dataset.cat;
      const input = container.querySelector(`.budget-input[data-cat="${CSS.escape(cat)}"]`);
      await setBudgetLimit(cat, Number.parseFloat(input.value) || 0);
      showToast(`Saved ${cat} budget limit.`);
      renderBudgetsManager();
    });
  });

  container.querySelectorAll(".btn-del-budget").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await deleteBudget(btn.dataset.cat);
      showToast(`Removed ${btn.dataset.cat} budget.`);
      renderBudgetsManager();
    });
  });
}

async function renderSettings() {
  state.settings = await getSettings();
  $("sett-api-key").value = state.settings.gemini_api_key || "";
  $("sett-currency").value = state.settings.currency || "₹";
  $("sett-theme").value = state.settings.theme || "dark";
  $("sett-income").value = state.settings.monthly_income ?? 50000;
  updateNotificationUI();
  updateAiBadge();
}

// --- Entry Actions (SMS Parse, OCR, CSV, Manual Save) ---
async function handleParseSms(rawText, sender = "") {
  if (!rawText.trim()) {
    showToast("Paste a bank or UPI SMS first.");
    return;
  }
  try {
    const parsed = await apiPost("/api/sms/parse", { sms_text: rawText, sender });
    $("form-merchant").value = parsed.merchant || "";
    $("form-amount").value = parsed.amount > 0 ? parsed.amount : "";
    $("form-payment").value = parsed.payment_mode || "UPI";
    $("form-bank").value = parsed.bank || "";
    $("form-date").value = parsed.date || new Date().toISOString().slice(0, 10);
    $("form-source").value = parsed.sms_source || "SMS Paste";
    $("form-items").focus();
    showToast(parsed.warning || "SMS parsed into form. Add what you bought!");
  } catch (err) {
    showToast(err.message);
  }
}

function fileToCompressedJpegBase64(file, maxDim = 1280) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
        resolve(dataUrl.split(",")[1]);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function handleReceiptFile(file) {
  if (!file) return;
  const statusEl = $("ocr-status");
  if (!state.settings?.gemini_api_key?.trim()) {
    statusEl.textContent = "Add your Gemini API key in Settings to use real Receipt Camera OCR.";
    showToast("Gemini API key required for Receipt OCR.");
    return;
  }

  statusEl.textContent = "Scanning receipt with your Gemini API key...";
  try {
    const base64 = await fileToCompressedJpegBase64(file);
    const data = await apiPost("/api/ocr-receipt", {
      image_base64: base64,
      mime_type: "image/jpeg",
    });

    $("form-merchant").value = data.merchant || "";
    $("form-amount").value = data.amount || "";
    $("form-payment").value = data.payment_mode || "Card";
    $("form-date").value = data.date || new Date().toISOString().slice(0, 10);
    $("form-source").value = "OCR";
    $("form-items").value = (data.items || [])
      .map((i) => {
        const qty = i.quantity > 1 ? `${i.quantity}x ` : "";
        const price = i.estimated_price ? ` Rs ${i.estimated_price}` : "";
        return `${qty}${i.item_name}${price}`;
      })
      .join("\n");

    statusEl.textContent = `Extracted ${data.items?.length || 0} item(s) from receipt.`;
    showToast("Receipt scanned! Review and click Save Expense.");
  } catch (err) {
    statusEl.textContent = err.message;
    showToast(err.message);
  }
}

function parseCsvLine(line) {
  const result = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) {
      result.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

async function handleCsvImport(file) {
  if (!file) return;
  const text = await file.text();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    showToast("CSV must include a header row and at least one transaction.");
    return;
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const dateIdx = headers.findIndex((h) => h.includes("date"));
  const merchIdx = headers.findIndex((h) =>
    h.includes("merchant") || h.includes("description") || h.includes("narration") || h.includes("particular")
  );
  const amtIdx = headers.findIndex((h) => h.includes("amount") || h.includes("debit") || h.includes("withdrawal"));
  const modeIdx = headers.findIndex((h) => h.includes("mode") || h.includes("payment"));

  if (merchIdx === -1 || amtIdx === -1) {
    showToast("CSV needs merchant/description and amount/debit columns.");
    return;
  }

  let imported = 0;
  for (const rowLine of lines.slice(1)) {
    const cols = parseCsvLine(rowLine);
    const rawAmt = (cols[amtIdx] || "").replace(/[^0-9.]/g, "");
    const amt = Number.parseFloat(rawAmt);
    const merchant = (cols[merchIdx] || "").trim();
    if (!amt || amt <= 0 || !merchant) continue;

    const rawDate = dateIdx >= 0 ? cols[dateIdx] : "";
    const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
    const catRes = await apiPost("/api/categorize", { items_text: merchant }).catch(() => null);

    await addTransaction({
      amount: amt,
      merchant,
      payment_mode: modeIdx >= 0 && cols[modeIdx] ? cols[modeIdx] : "Bank Transfer",
      bank: "CSV Import",
      date: isoDate,
      sms_source: "CSV",
      items: catRes?.items || [{ item_name: merchant, category: "Miscellaneous", subcategory: "General", estimated_price: amt, quantity: 1 }],
    });
    imported++;
  }

  showToast(`Imported ${imported} transaction(s) from CSV.`);
  switchView("dashboard");
}

// --- Transaction Detail / Edit Modal ---
function appendEditItemRow(item) {
  const row = document.createElement("div");
  row.className = "item-editor-row";
  const options = OFFICIAL_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c)}" ${c === item.category ? "selected" : ""}>${escapeHtml(c)}</option>`
  ).join("");

  row.innerHTML = `
    <input type="text" class="form-control edit-item-name" value="${escapeHtml(item.item_name)}" placeholder="Item" required />
    <select class="form-control edit-item-cat">${options}</select>
    <input type="number" step="0.01" class="form-control edit-item-price" value="${item.estimated_price ?? 0}" placeholder="Price" />
    <input type="number" min="1" class="form-control edit-item-qty" value="${item.quantity ?? 1}" placeholder="Qty" />
    <button type="button" class="btn btn-danger btn-sm btn-remove-item"><i class="fas fa-trash"></i></button>
  `;
  row.querySelector(".btn-remove-item").addEventListener("click", () => row.remove());
  $("edit-items-container").appendChild(row);
}

async function openTxModal(txId) {
  const txns = await getTransactions();
  const tx = txns.find((t) => t.id === txId);
  if (!tx) return;

  state.editingTx = tx;
  $("edit-tx-id").value = String(tx.id);
  $("edit-merchant").value = tx.merchant;
  $("edit-amount").value = String(tx.amount);
  $("edit-payment").value = tx.payment_mode;
  $("edit-bank").value = tx.bank || "";
  $("edit-date").value = tx.date;

  const container = $("edit-items-container");
  container.innerHTML = "";
  (tx.items || []).forEach(appendEditItemRow);

  $("tx-modal").classList.add("open");
}

function closeTxModal() {
  $("tx-modal").classList.remove("open");
  state.editingTx = null;
}

// --- Search ---
async function executeSearch() {
  const query = $("search-input").value.trim();
  if (!query) return;

  let filters = {};
  try {
    filters = await apiPost("/api/nlp-search", {
      query,
      current_year: new Date().getFullYear(),
    });
  } catch {
    filters = {};
  }

  $("search-mode-badge").textContent =
    filters.ai_mode === "gemini" ? "Parsed with Gemini AI" : "Parsed with Local NLP";
  const activeFilterChips = Object.entries(filters)
    .filter(([k, v]) => k !== "ai_mode" && v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" • ");
  $("search-filters-summary").textContent = activeFilterChips
    ? `Active filters: ${activeFilterChips}`
    : "Keyword match across merchants & items";

  const results = await filterTransactions(filters, query);
  renderTransactionRows($("search-results"), results, "No matching transactions found on this device.");
}

// --- Bootstrapping ---
function resetEntryForm() {
  $("expense-form").reset();
  $("form-date").value = new Date().toISOString().slice(0, 10);
  $("form-source").value = "Manual";
  $("ocr-status").textContent = "";
}

async function boot() {
  await initDb();
  state.settings = await getSettings();
  applyTheme(state.settings.theme);
  updateAiBadge();
  $("form-date").value = new Date().toISOString().slice(0, 10);

  await registerServiceWorker();
  updateNotificationUI();

  // Prompt notification permission nicely on first load if browser allows, otherwise show banner
  if ("Notification" in window && Notification.permission === "default" && !state.settings.notif_prompt_dismissed) {
    try {
      const perm = await Notification.requestPermission();
      updateNotificationUI();
      if (perm === "granted") {
        await sendBrowserNotification("ExpenseIQ Ready", {
          body: "Budget threshold alerts are active on this device.",
          tag: "expenseiq-ready",
        });
      }
    } catch {
      updateNotificationUI();
    }
  }

  // Handle Android PWA Share Target (?share_text=...)
  const params = new URLSearchParams(window.location.search);
  const sharedText = params.get("share_text") || params.get("share_title") || "";
  if (sharedText.trim()) {
    await switchView("entry");
    $("sms-body").value = sharedText.trim();
    await handleParseSms(sharedText.trim(), "Shared SMS");
    window.history.replaceState({}, "", "/");
  } else {
    await renderDashboard();
  }
}

// Event Listeners
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  $("btn-install-pwa").style.display = "inline-flex";
});

$("btn-install-pwa").addEventListener("click", async () => {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  $("btn-install-pwa").style.display = "none";
});

document.querySelectorAll(".nav-btn, .mobile-nav-btn, [data-goto]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view || btn.dataset.goto;
    if (view) switchView(view);
  });
});

$("btn-enable-notif").addEventListener("click", requestNotificationPermission);
$("btn-dismiss-notif").addEventListener("click", async () => {
  await setSetting("notif_prompt_dismissed", true);
  state.settings.notif_prompt_dismissed = true;
  updateNotificationUI();
});

$("quick-manual").addEventListener("click", () => {
  switchView("entry");
  $("form-merchant").focus();
});
$("quick-sms").addEventListener("click", () => {
  switchView("entry");
  $("sms-body").focus();
});
$("quick-ocr").addEventListener("click", () => {
  switchView("entry");
  $("receipt-file-input").click();
});
$("quick-csv").addEventListener("click", () => {
  switchView("entry");
  $("csv-file-input").click();
});

$("btn-parse-sms").addEventListener("click", () =>
  handleParseSms($("sms-body").value, $("sms-sender").value)
);
$("btn-scan-receipt").addEventListener("click", () => $("receipt-file-input").click());
$("receipt-file-input").addEventListener("change", (e) => handleReceiptFile(e.target.files[0]));
$("btn-import-csv").addEventListener("click", () => $("csv-file-input").click());
$("csv-file-input").addEventListener("change", (e) => handleCsvImport(e.target.files[0]));
$("btn-reset-form").addEventListener("click", resetEntryForm);

$("expense-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("btn-save-expense");
  btn.disabled = true;

  try {
    const merchant = $("form-merchant").value.trim();
    const amount = Number.parseFloat($("form-amount").value);
    const payment_mode = $("form-payment").value;
    const bank = $("form-bank").value.trim() || "Manual";
    const date = $("form-date").value;
    const itemsText = $("form-items").value.trim();
    const sms_source = $("form-source").value || "Manual";

    let items = [];
    if (itemsText) {
      const catData = await apiPost("/api/categorize", { items_text: itemsText });
      items = catData.items || [];
    } else {
      const catData = await apiPost("/api/categorize", { items_text: merchant });
      items = catData.items?.length
        ? catData.items
        : [{ item_name: merchant, category: "Miscellaneous", subcategory: "General", estimated_price: amount, quantity: 1 }];
    }

    await addTransaction({ amount, merchant, payment_mode, bank, date, sms_source, items });
    const affected = new Set(items.map((i) => i.category || "Miscellaneous"));
    await checkBudgetThresholdAlerts(affected);

    resetEntryForm();
    showToast("Expense saved to device!");
    await switchView("dashboard");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

$("reports-period").addEventListener("change", renderReports);
$("btn-search").addEventListener("click", executeSearch);
$("search-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") executeSearch();
});
$("btn-refresh-insights").addEventListener("click", renderInsights);

$("btn-add-budget").addEventListener("click", async () => {
  const cat = $("new-budget-cat").value;
  const limit = Number.parseFloat($("new-budget-limit").value);
  if (!cat || Number.isNaN(limit) || limit < 0) {
    showToast("Enter a valid monthly budget amount.");
    return;
  }
  await setBudgetLimit(cat, limit);
  $("new-budget-limit").value = "";
  showToast(`Updated ${cat} budget.`);
  renderBudgetsManager();
});

$("btn-close-modal").addEventListener("click", closeTxModal);
$("tx-modal").addEventListener("click", (e) => {
  if (e.target === $("tx-modal")) closeTxModal();
});
$("btn-add-edit-item").addEventListener("click", () =>
  appendEditItemRow({ item_name: "", category: "Miscellaneous", estimated_price: 0, quantity: 1 })
);

$("tx-edit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.editingTx) return;
  const rows = Array.from($("edit-items-container").querySelectorAll(".item-editor-row"));
  const items = rows.map((r) => ({
    item_name: r.querySelector(".edit-item-name").value.trim() || "Item",
    category: r.querySelector(".edit-item-cat").value,
    subcategory: "General",
    estimated_price: Number.parseFloat(r.querySelector(".edit-item-price").value) || 0,
    quantity: Number.parseInt(r.querySelector(".edit-item-qty").value, 10) || 1,
  }));

  await updateTransaction(state.editingTx.id, {
    merchant: $("edit-merchant").value,
    amount: Number.parseFloat($("edit-amount").value),
    payment_mode: $("edit-payment").value,
    bank: $("edit-bank").value,
    date: $("edit-date").value,
    time: state.editingTx.time,
    sms_source: state.editingTx.sms_source,
    created_at: state.editingTx.created_at,
    items,
  });

  closeTxModal();
  showToast("Transaction updated.");
  if (state.view === "search") await executeSearch();
  else await renderDashboard();
});

$("btn-delete-tx").addEventListener("click", async () => {
  if (!state.editingTx) return;
  await deleteTransaction(state.editingTx.id);
  closeTxModal();
  showToast("Transaction deleted.");
  if (state.view === "search") await executeSearch();
  else await renderDashboard();
});

// Settings Handlers
$("btn-save-key").addEventListener("click", async () => {
  const key = $("sett-api-key").value.trim();
  const statusEl = $("key-verify-status");
  if (!key) {
    statusEl.textContent = "Paste a Gemini API key first.";
    return;
  }
  statusEl.textContent = "Verifying key with Gemini...";
  try {
    const res = await apiPost("/api/verify-key", { api_key: key });
    await setSetting("gemini_api_key", key);
    state.settings.gemini_api_key = key;
    updateAiBadge();
    statusEl.style.color = "var(--emerald-500)";
    statusEl.textContent = `Verified (${res.model}) and saved on this device.`;
  } catch (err) {
    statusEl.style.color = "var(--danger)";
    statusEl.textContent = err.message;
  }
});

$("btn-clear-key").addEventListener("click", async () => {
  await setSetting("gemini_api_key", "");
  state.settings.gemini_api_key = "";
  $("sett-api-key").value = "";
  $("key-verify-status").textContent = "Key removed. Using offline rules engine.";
  updateAiBadge();
});

$("sett-currency").addEventListener("change", async (e) => {
  await setSetting("currency", e.target.value);
  state.settings.currency = e.target.value;
  showToast("Currency updated.");
});

$("sett-theme").addEventListener("change", async (e) => {
  await setSetting("theme", e.target.value);
  state.settings.theme = e.target.value;
  applyTheme(e.target.value);
});

$("sett-income").addEventListener("change", async (e) => {
  const val = Number.parseFloat(e.target.value) || 0;
  await setSetting("monthly_income", val);
  state.settings.monthly_income = val;
  showToast("Monthly income saved.");
});

$("btn-test-notif").addEventListener("click", async () => {
  const granted = Notification.permission === "granted" || (await requestNotificationPermission());
  if (granted) {
    await sendBrowserNotification("ExpenseIQ Test Alert", {
      body: "Browser notifications are working on your device!",
      tag: "expenseiq-test",
    });
  }
});

$("btn-export-csv").addEventListener("click", async () => {
  const txns = await getTransactions();
  const header = ["ID", "Date", "Time", "Merchant", "Amount", "Payment Mode", "Bank", "Source", "Items"];
  const rows = txns.map((t) => [
    t.id,
    t.date,
    t.time,
    `"${String(t.merchant || "").replace(/"/g, '""')}"`,
    t.amount,
    t.payment_mode,
    `"${String(t.bank || "").replace(/"/g, '""')}"`,
    t.sms_source,
    `"${(t.items || []).map((i) => `${i.item_name} (${i.category})`).join("; ").replace(/"/g, '""')}"`,
  ]);
  const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "expenseiq_transactions.csv";
  a.click();
});

$("btn-export-json").addEventListener("click", async () => {
  const data = await exportAllDataJson();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `expenseiq_backup_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});

$("btn-import-json").addEventListener("click", () => $("json-import-input").click());
$("json-import-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    await importAllDataJson(parsed);
    showToast("Backup restored to this device.");
    switchView("dashboard");
  } catch (err) {
    showToast(err.message);
  }
});

$("btn-clear-data").addEventListener("click", async () => {
  if (!confirm("Delete all transactions and reset budgets on this device?")) return;
  await clearAllDeviceData();
  showToast("Local data cleared.");
  switchView("dashboard");
});

boot();

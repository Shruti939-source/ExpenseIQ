export const OFFICIAL_CATEGORIES = [
  "sent money to friend",
  "sent money to family",
  "Groceries",
  "Nutrition",
  "Medical",
  "Shopping",
  "Travel",
  "Fuel",
  "Entertainment",
  "Education",
  "Rent",
  "Utilities",
  "Bills",
  "Investment",
  "Personal Care",
  "Electronics",
  "Dining",
  "Coffee",
  "Subscriptions",
  "Fitness",
  "Gifts",
  "Miscellaneous",
];

const DEFAULT_BUDGETS = [
  { category: "Groceries", amount_limit: 8000 },
  { category: "Nutrition", amount_limit: 5000 },
  { category: "Medical", amount_limit: 3000 },
  { category: "Shopping", amount_limit: 10000 },
  { category: "Travel", amount_limit: 4000 },
  { category: "Fuel", amount_limit: 6000 },
  { category: "Entertainment", amount_limit: 5000 },
  { category: "Dining", amount_limit: 4000 },
  { category: "Coffee", amount_limit: 1500 },
  { category: "Electronics", amount_limit: 15000 },
  { category: "sent money to friend", amount_limit: 5000 },
  { category: "sent money to family", amount_limit: 10000 },
  { category: "Miscellaneous", amount_limit: 3000 },
];

const DEFAULT_SETTINGS = {
  currency: "₹",
  theme: "dark",
  monthly_income: 50000,
  gemini_api_key: "",
  notif_prompt_dismissed: false,
};

const DB_NAME = "expenseiq_db_v1";
const DB_VERSION = 1;

let dbInstance = null;

function openDb() {
  if (dbInstance) return Promise.resolve(dbInstance);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains("transactions")) {
        const txStore = db.createObjectStore("transactions", {
          keyPath: "id",
          autoIncrement: true,
        });
        txStore.createIndex("date", "date", { unique: false });
      }
      if (!db.objectStoreNames.contains("budgets")) {
        db.createObjectStore("budgets", { keyPath: "category" });
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", { keyPath: "key" });
      }
    };
    req.onsuccess = () => {
      dbInstance = req.result;
      resolve(dbInstance);
    };
    req.onerror = () => reject(req.error);
  });
}

function txPromise(storeName, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const result = fn(store);
        tx.oncomplete = () => resolve(result?.result !== undefined ? result.result : result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

function getAllFromStore(storeName) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      })
  );
}

export async function initDb() {
  await openDb();
  const existingBudgets = await getAllFromStore("budgets");
  if (existingBudgets.length === 0) {
    await openDb().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction("budgets", "readwrite");
          const store = tx.objectStore("budgets");
          for (const b of DEFAULT_BUDGETS) store.put(b);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        })
    );
  }

  const existingSettings = await getAllFromStore("settings");
  const existingKeys = new Set(existingSettings.map((s) => s.key));
  const missing = Object.entries(DEFAULT_SETTINGS).filter(([k]) => !existingKeys.has(k));
  if (missing.length > 0) {
    await openDb().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction("settings", "readwrite");
          const store = tx.objectStore("settings");
          for (const [key, value] of missing) store.put({ key, value });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        })
    );
  }
}

export async function getSettings() {
  const rows = await getAllFromStore("settings");
  const merged = { ...DEFAULT_SETTINGS };
  for (const row of rows) merged[row.key] = row.value;
  return merged;
}

export async function setSetting(key, value) {
  return txPromise("settings", "readwrite", (store) => store.put({ key, value }));
}

export async function getTransactions() {
  const rows = await getAllFromStore("transactions");
  return rows.sort((a, b) => {
    const cmpDate = (b.date || "").localeCompare(a.date || "");
    if (cmpDate !== 0) return cmpDate;
    const cmpTime = (b.time || "").localeCompare(a.time || "");
    if (cmpTime !== 0) return cmpTime;
    return (b.id || 0) - (a.id || 0);
  });
}

function normalizeItemsForTransaction(amount, items) {
  const list = Array.isArray(items) && items.length > 0
    ? items
    : [{ item_name: "General Purchase", category: "Miscellaneous", subcategory: "General", estimated_price: amount, quantity: 1 }];

  const pricedTotal = list.reduce(
    (sum, item) =>
      typeof item.estimated_price === "number" && item.estimated_price > 0
        ? sum + item.estimated_price * (item.quantity || 1)
        : sum,
    0
  );
  const unpriced = list.filter((i) => typeof i.estimated_price !== "number" || i.estimated_price <= 0);
  const remaining = Math.max(amount - pricedTotal, 0);
  const perUnpriced = unpriced.length > 0 ? remaining / unpriced.length : 0;

  return list.map((item) => {
    const qty = Math.max(Number.parseInt(item.quantity, 10) || 1, 1);
    const hasPrice = typeof item.estimated_price === "number" && item.estimated_price > 0;
    return {
      item_name: String(item.item_name || "Item").trim(),
      category: item.category || "Miscellaneous",
      subcategory: item.subcategory || "General",
      estimated_price: hasPrice ? Number(item.estimated_price) : Number((perUnpriced / qty).toFixed(2)),
      quantity: qty,
      notes: item.notes || "",
    };
  });
}

export async function addTransaction(payload) {
  const amount = Number.parseFloat(payload.amount) || 0;
  const record = {
    amount,
    merchant: String(payload.merchant || "UNKNOWN MERCHANT").trim().toUpperCase(),
    payment_mode: payload.payment_mode || "UPI",
    bank: String(payload.bank || "Manual").trim(),
    date: payload.date || new Date().toISOString().slice(0, 10),
    time: payload.time || new Date().toTimeString().slice(0, 5),
    sms_source: payload.sms_source || "Manual",
    created_at: new Date().toISOString(),
    items: normalizeItemsForTransaction(amount, payload.items),
  };
  return txPromise("transactions", "readwrite", (store) => store.add(record));
}

export async function updateTransaction(id, payload) {
  const amount = Number.parseFloat(payload.amount) || 0;
  const record = {
    id: Number(id),
    amount,
    merchant: String(payload.merchant || "UNKNOWN MERCHANT").trim().toUpperCase(),
    payment_mode: payload.payment_mode || "UPI",
    bank: String(payload.bank || "Manual").trim(),
    date: payload.date || new Date().toISOString().slice(0, 10),
    time: payload.time || "00:00",
    sms_source: payload.sms_source || "Manual",
    created_at: payload.created_at || new Date().toISOString(),
    items: normalizeItemsForTransaction(amount, payload.items),
  };
  return txPromise("transactions", "readwrite", (store) => store.put(record));
}

export async function deleteTransaction(id) {
  return txPromise("transactions", "readwrite", (store) => store.delete(Number(id)));
}

export async function setBudgetLimit(category, amountLimit) {
  return txPromise("budgets", "readwrite", (store) =>
    store.put({ category, amount_limit: Math.max(Number(amountLimit) || 0, 0) })
  );
}

export async function deleteBudget(category) {
  return txPromise("budgets", "readwrite", (store) => store.delete(category));
}

function getMonthRange(year, monthIndexZeroBased) {
  const start = `${year}-${String(monthIndexZeroBased + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(year, monthIndexZeroBased + 1, 0).getDate();
  const end = `${year}-${String(monthIndexZeroBased + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { start, end };
}

export async function getBudgetsWithSpent() {
  const [budgets, txns] = await Promise.all([getAllFromStore("budgets"), getTransactions()]);
  const now = new Date();
  const { start, end } = getMonthRange(now.getFullYear(), now.getMonth());

  const spentMap = new Map();
  for (const tx of txns) {
    if (tx.date >= start && tx.date <= end) {
      for (const item of tx.items || []) {
        const prev = spentMap.get(item.category) || 0;
        spentMap.set(item.category, prev + (item.estimated_price || 0) * (item.quantity || 1));
      }
    }
  }

  const budgetMap = new Map(budgets.map((b) => [b.category, b.amount_limit]));
  for (const cat of spentMap.keys()) {
    if (!budgetMap.has(cat)) budgetMap.set(cat, 0);
  }

  return Array.from(budgetMap.entries())
    .map(([category, amount_limit]) => ({
      category,
      amount_limit,
      spent_amount: spentMap.get(category) || 0,
    }))
    .sort((a, b) => b.spent_amount - a.spent_amount || a.category.localeCompare(b.category));
}

export async function computeStatsAndInsightsInput() {
  const [txns, budgets, settings] = await Promise.all([
    getTransactions(),
    getAllFromStore("budgets"),
    getSettings(),
  ]);

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const weekAgoDate = new Date(now);
  weekAgoDate.setDate(now.getDate() - 6);
  const weekAgoStr = `${weekAgoDate.getFullYear()}-${String(weekAgoDate.getMonth() + 1).padStart(2, "0")}-${String(weekAgoDate.getDate()).padStart(2, "0")}`;

  const thisMonth = getMonthRange(now.getFullYear(), now.getMonth());
  const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastMonth = getMonthRange(prevDate.getFullYear(), prevDate.getMonth());

  let monthTotal = 0;
  let lastMonthTotal = 0;
  let todayTotal = 0;
  let weekTotal = 0;

  const thisMonthCat = new Map();
  const lastMonthCat = new Map();
  const merchantTotals = new Map();
  const itemCounts = new Map();
  const dayTotals = new Map();
  const monthTotals = new Map();
  let mostExpensiveItem = { name: "None", price: 0 };

  for (const tx of txns) {
    const amt = tx.amount || 0;
    if (tx.date >= thisMonth.start && tx.date <= thisMonth.end) monthTotal += amt;
    if (tx.date >= lastMonth.start && tx.date <= lastMonth.end) lastMonthTotal += amt;
    if (tx.date === todayStr) todayTotal += amt;
    if (tx.date >= weekAgoStr && tx.date <= todayStr) weekTotal += amt;

    if (tx.merchant) {
      merchantTotals.set(tx.merchant, (merchantTotals.get(tx.merchant) || 0) + amt);
    }
    if (tx.date) {
      dayTotals.set(tx.date, (dayTotals.get(tx.date) || 0) + amt);
      const ym = tx.date.slice(0, 7);
      monthTotals.set(ym, (monthTotals.get(ym) || 0) + amt);
    }

    for (const item of tx.items || []) {
      const lineTotal = (item.estimated_price || 0) * (item.quantity || 1);
      if (tx.date >= thisMonth.start && tx.date <= thisMonth.end) {
        thisMonthCat.set(item.category, (thisMonthCat.get(item.category) || 0) + lineTotal);
      }
      if (tx.date >= lastMonth.start && tx.date <= lastMonth.end) {
        lastMonthCat.set(item.category, (lastMonthCat.get(item.category) || 0) + lineTotal);
      }
      if (item.item_name) {
        itemCounts.set(item.item_name, (itemCounts.get(item.item_name) || 0) + (item.quantity || 1));
      }
      if ((item.estimated_price || 0) > mostExpensiveItem.price) {
        mostExpensiveItem = { name: item.item_name, price: item.estimated_price || 0 };
      }
    }
  }

  const budgetLimitMap = new Map(budgets.map((b) => [b.category, b.amount_limit]));
  const allCats = new Set([...thisMonthCat.keys(), ...lastMonthCat.keys(), ...budgetLimitMap.keys()]);
  const insightsData = Array.from(allCats).map((cat) => ({
    category: cat,
    limit: budgetLimitMap.get(cat) || 0,
    spent: thisMonthCat.get(cat) || 0,
    last_month_spent: lastMonthCat.get(cat) || 0,
  }));

  const topEntry = (map) => {
    let bestKey = "None";
    let bestVal = -1;
    for (const [k, v] of map.entries()) {
      if (v > bestVal) {
        bestKey = k;
        bestVal = v;
      }
    }
    return bestKey;
  };

  const daysElapsed = Math.max(now.getDate(), 1);
  const avgDaily = monthTotal / daysElapsed;
  const income = Number.parseFloat(settings.monthly_income) || 0;

  return {
    dashboard_stats: {
      month_spending: monthTotal,
      last_month_spending: lastMonthTotal,
      week_spending: weekTotal,
      today_spending: todayTotal,
      total_transactions: txns.length,
    },
    statistics: {
      most_purchased_item: topEntry(itemCounts),
      most_expensive_item: mostExpensiveItem.name,
      most_visited_merchant: topEntry(merchantTotals),
      avg_daily_spend: avgDaily,
      avg_weekly_spend: avgDaily * 7,
      highest_spending_day: topEntry(dayTotals),
      highest_spending_month: topEntry(monthTotals),
      monthly_savings_estimate: income > 0 ? Math.max(income - monthTotal, 0) : 0,
    },
    insights_data: insightsData,
  };
}

export async function computeReports(period = "month") {
  const txns = await getTransactions();
  const now = new Date();

  let startDate = "0000-01-01";
  if (period === "month") {
    startDate = getMonthRange(now.getFullYear(), now.getMonth()).start;
  } else if (period === "3months") {
    const d = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    startDate = getMonthRange(d.getFullYear(), d.getMonth()).start;
  }

  const catTotals = new Map();
  const payTotals = new Map();
  const trendTotals = new Map();

  for (const tx of txns) {
    const ym = (tx.date || "").slice(0, 7);
    if (ym) trendTotals.set(ym, (trendTotals.get(ym) || 0) + (tx.amount || 0));

    if ((tx.date || "") >= startDate) {
      const mode = tx.payment_mode || "UPI";
      payTotals.set(mode, (payTotals.get(mode) || 0) + (tx.amount || 0));
      for (const item of tx.items || []) {
        const val = (item.estimated_price || 0) * (item.quantity || 1);
        catTotals.set(item.category, (catTotals.get(item.category) || 0) + val);
      }
    }
  }

  const monthly_trend = Array.from(trendTotals.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-6)
    .map(([month, spent]) => ({ month, spent }));

  return {
    category_shares: Array.from(catTotals.entries())
      .map(([category, spent]) => ({ category, spent }))
      .sort((a, b) => b.spent - a.spent),
    payment_shares: Array.from(payTotals.entries()).map(([payment_mode, spent]) => ({
      payment_mode,
      spent,
    })),
    monthly_trend,
  };
}

export async function filterTransactions(filters, rawQuery = "") {
  const txns = await getTransactions();
  const hasStructured =
    filters &&
    ["category", "merchant", "min_amount", "max_amount", "year", "month", "item_name", "payment_mode"].some(
      (k) => filters[k] !== undefined && filters[k] !== null && filters[k] !== ""
    );

  if (!hasStructured && rawQuery.trim()) {
    const q = rawQuery.trim().toLowerCase();
    return txns.filter(
      (tx) =>
        (tx.merchant || "").toLowerCase().includes(q) ||
        (tx.bank || "").toLowerCase().includes(q) ||
        (tx.payment_mode || "").toLowerCase().includes(q) ||
        (tx.items || []).some(
          (i) =>
            (i.item_name || "").toLowerCase().includes(q) ||
            (i.category || "").toLowerCase().includes(q) ||
            (i.subcategory || "").toLowerCase().includes(q)
        )
    );
  }

  return txns.filter((tx) => {
    if (filters.merchant && !(tx.merchant || "").toUpperCase().includes(filters.merchant.toUpperCase())) {
      return false;
    }
    if (filters.min_amount !== undefined && (tx.amount || 0) < filters.min_amount) return false;
    if (filters.max_amount !== undefined && (tx.amount || 0) > filters.max_amount) return false;
    if (filters.payment_mode && (tx.payment_mode || "").toLowerCase() !== filters.payment_mode.toLowerCase()) {
      return false;
    }
    if (filters.year !== undefined) {
      const prefix =
        filters.month !== undefined
          ? `${filters.year}-${String(filters.month).padStart(2, "0")}-`
          : `${filters.year}-`;
      if (!(tx.date || "").startsWith(prefix)) return false;
    } else if (filters.month !== undefined) {
      const mStr = `-${String(filters.month).padStart(2, "0")}-`;
      if (!(tx.date || "").includes(mStr)) return false;
    }
    if (filters.category) {
      const matchCat = (tx.items || []).some(
        (i) => (i.category || "").toLowerCase() === filters.category.toLowerCase()
      );
      if (!matchCat) return false;
    }
    if (filters.item_name) {
      const needle = filters.item_name.toLowerCase();
      const matchItem = (tx.items || []).some(
        (i) =>
          (i.item_name || "").toLowerCase().includes(needle) ||
          (i.subcategory || "").toLowerCase().includes(needle)
      );
      if (!matchItem) return false;
    }
    return true;
  });
}

export async function exportAllDataJson() {
  const [transactions, budgets, settings] = await Promise.all([
    getTransactions(),
    getAllFromStore("budgets"),
    getAllFromStore("settings"),
  ]);
  return {
    exported_at: new Date().toISOString(),
    version: 1,
    transactions,
    budgets,
    settings: settings.filter((s) => s.key !== "gemini_api_key"),
  };
}

export async function importAllDataJson(payload) {
  if (!payload || !Array.isArray(payload.transactions)) {
    throw new Error("Invalid backup JSON file.");
  }
  await openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(["transactions", "budgets"], "readwrite");
        const txStore = tx.objectStore("transactions");
        for (const item of payload.transactions) {
          const clean = { ...item };
          delete clean.id;
          txStore.add(clean);
        }
        if (Array.isArray(payload.budgets)) {
          const bStore = tx.objectStore("budgets");
          for (const b of payload.budgets) {
            if (b.category && typeof b.amount_limit === "number") bStore.put(b);
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      })
  );
}

export async function clearAllDeviceData() {
  await openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(["transactions", "budgets"], "readwrite");
        tx.objectStore("transactions").clear();
        const bStore = tx.objectStore("budgets");
        bStore.clear();
        for (const b of DEFAULT_BUDGETS) bStore.put(b);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      })
  );
}

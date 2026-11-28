import { CATEGORIES, type Category, normalizeCategory } from "./categories.mts";

export interface CategorizedItem {
  item_name: string;
  category: Category;
  subcategory: string;
  estimated_price: number | null;
  quantity: number;
}

export interface CategorizationResult {
  category: Category;
  items: CategorizedItem[];
  ai_mode: "gemini" | "local";
}

export interface NlpSearchFilters {
  category?: Category;
  merchant?: string;
  min_amount?: number;
  max_amount?: number;
  year?: number;
  month?: number;
  item_name?: string;
  payment_mode?: string;
  ai_mode?: "gemini" | "local";
}

export interface BudgetInsightInput {
  category: string;
  limit: number;
  spent: number;
  last_month_spent: number;
}

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

const ITEM_RULES: Array<[RegExp, Category, string]> = [
  [/\b(friend|bro|buddy|guy|roommate|splitwise|pay\s+back|owed)\b/i, "sent money to friend", "Friend Transfer"],
  [/\b(mom|dad|sister|brother|wife|husband|son|daughter|family|home\s+transfer|rent\s+to\s+parents)\b/i, "sent money to family", "Family Transfer"],
  [/\b(coffee|tea|chai|latte|espresso|cappuccino|starbucks|blue\s+tokai|cafe|ccd)\b/i, "Coffee", "Coffee Shop"],
  [/\b(chicken|egg|eggs|protein|whey|creatine|fish|meat|beef|pork|mutton|paneer|tofu|supplements|salad|gym\s+diet)\b/i, "Nutrition", "Protein & Nutrition"],
  [/\b(medicine|tablet|tablets|pill|hospital|doctor|clinic|pharmacy|chemist|dentist|paracetamol|vaccine|cough|medical|health|syrup|multivitamins)\b/i, "Medical", "Healthcare"],
  [/\b(nike|adidas|puma|shoes|sneakers|footwear|tshirt|shirt|jeans|pants|jacket|dress|clothing|socks|mall|zara|h&m)\b/i, "Shopping", "Clothing & Apparel"],
  [/\b(shopping|amazon|flipkart|myntra|meesho|order|purchase)\b/i, "Shopping", "Online Retail"],
  [/\b(petrol|diesel|fuel|cng|gasoline|shell|hp\s+petrol|bpcl|iocl)\b/i, "Fuel", "Vehicle Fuel"],
  [/\b(uber|ola|rapido|cab|taxi|metro|bus|train|flight|ticket|travel|auto|rickshaw|irctc|airasia|indigo)\b/i, "Travel", "Commute"],
  [/\b(movie|cinema|netflix|spotify|disney|hotstar|youtube\s+premium|concert|game|ps5|xbox|steam|playstation|arcade|pub|bar|club|party)\b/i, "Entertainment", "Leisure"],
  [/\b(book|books|course|udemy|coursera|tuition|school|college|fees|stationery|pen|pencil|exam)\b/i, "Education", "Learning"],
  [/\b(rent|maintenance|flat\s+rent|pg\s+rent|deposit)\b/i, "Rent", "Housing"],
  [/\b(electricity|water|wifi|internet|broadband|gas\s+cylinder|piped\s+gas|trash|utility)\b/i, "Utilities", "Utilities"],
  [/\b(recharge|jio|airtel|vi|mobile\s+bill|postpaid|prepaid|dth|cable|credit\s+card\s+payment|insurance\s+premium|tax)\b/i, "Bills", "Regular Bills"],
  [/\b(mutual\s+fund|stock|shares|sip|investment|gold|crypto|bitcoin|eth|groww|zerodha|fixed\s+deposit)\b/i, "Investment", "Savings & Stocks"],
  [/\b(shampoo|soap|toothpaste|brush|facewash|salon|barber|haircut|parlour|makeup|perfume|deodorant|waxing|trimmer)\b/i, "Personal Care", "Grooming"],
  [/\b(laptop|mobile|phone|iphone|macbook|charger|mouse|keyboard|monitor|headphones|earbuds|tv|electronics|gadget|usb|router)\b/i, "Electronics", "Gadgets"],
  [/\b(restaurant|zomato|swiggy|dining|lunch|dinner|breakfast|pizza|burger|subway|kfc|mcdonald|food\s+court|food|eatout|cookie)\b/i, "Dining", "Restaurants"],
  [/\b(gym|fitness|yoga|workout|crossfit|cult|cultfit|dumbbell|sports|badminton|football|cricket|running)\b/i, "Fitness", "Gym Membership"],
  [/\b(gift|birthday|anniversary|flowers|bouquet|chocolate|rakhi|diwali\s+gift)\b/i, "Gifts", "Present"],
  [/\b(milk|bread|groceries|grocery|dmart|bigbasket|blinkit|zepto|sugar|rice|wheat|atta|dal|oil|butter|cheese|vegetables|veg|fruits|apple|banana|onion|potato|salt|spices|curd)\b/i, "Groceries", "Groceries"],
];

export function localCategorizeItem(rawItem: string): CategorizedItem {
  let cleanName = rawItem.trim();
  let price: number | null = null;
  let qty = 1;

  const priceMatch = cleanName.match(/(?:[-–]\s*)?(?:Rs\.?|INR|₹)?\s*(\d+(?:\.\d{1,2})?)\s*$/i);
  if (priceMatch && priceMatch.index !== undefined) {
    const candidate = Number.parseFloat(priceMatch[1]);
    if (!Number.isNaN(candidate) && cleanName.slice(0, priceMatch.index).trim().length > 0) {
      price = candidate;
      cleanName = cleanName.slice(0, priceMatch.index).replace(/[-–]\s*$/, "").trim();
    }
  }

  const qtyMatch = cleanName.match(/\b(?:x|qty|nos|qnty)\s*(\d+)\b|\b(\d+)\s*(?:x|qty|nos|qnty)\b/i);
  if (qtyMatch) {
    const val = Number.parseInt(qtyMatch[1] || qtyMatch[2], 10);
    if (!Number.isNaN(val) && val > 0) {
      qty = val;
      cleanName = cleanName.replace(qtyMatch[0], "").trim();
    }
  } else {
    const startQty = cleanName.match(/^(\d+)\s+([a-zA-Z].*)$/);
    if (startQty) {
      const val = Number.parseInt(startQty[1], 10);
      if (!Number.isNaN(val) && val > 0) {
        qty = val;
        cleanName = startQty[2].trim();
      }
    }
  }

  cleanName = cleanName.replace(/^[-\s*•\d]+/, "").trim() || "Item";

  let matchedCat: Category = "Miscellaneous";
  let matchedSub = "General";
  for (const [regex, cat, sub] of ITEM_RULES) {
    if (regex.test(cleanName)) {
      matchedCat = cat;
      matchedSub = sub;
      break;
    }
  }

  return {
    item_name: toTitleCase(cleanName),
    category: matchedCat,
    subcategory: matchedSub,
    estimated_price: price,
    quantity: qty,
  };
}

export function localCategorizeItems(itemsText: string): CategorizationResult {
  const rawItems = itemsText
    .split(/\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawItems.length === 0) {
    return { category: "Miscellaneous", items: [], ai_mode: "local" };
  }

  const parsedItems = rawItems.map(localCategorizeItem);
  const tally = new Map<Category, number>();
  for (const item of parsedItems) {
    tally.set(item.category, (tally.get(item.category) ?? 0) + 1);
  }

  let dominant: Category = "Miscellaneous";
  let bestCount = -1;
  for (const [cat, count] of tally.entries()) {
    if (count > bestCount) {
      dominant = cat;
      bestCount = count;
    }
  }

  return {
    category: dominant,
    items: parsedItems,
    ai_mode: "local",
  };
}

const STEM_MAPPINGS: Record<string, Category> = {
  grocery: "Groceries",
  groceries: "Groceries",
  friend: "sent money to friend",
  friends: "sent money to friend",
  family: "sent money to family",
  families: "sent money to family",
  medical: "Medical",
  medicine: "Medical",
  nutrition: "Nutrition",
  shop: "Shopping",
  shopping: "Shopping",
  travel: "Travel",
  fuel: "Fuel",
  petrol: "Fuel",
  entertainment: "Entertainment",
  education: "Education",
  rent: "Rent",
  utilities: "Utilities",
  utility: "Utilities",
  bills: "Bills",
  bill: "Bills",
  investment: "Investment",
  personal: "Personal Care",
  electronics: "Electronics",
  electronic: "Electronics",
  dining: "Dining",
  dine: "Dining",
  coffee: "Coffee",
  subscriptions: "Subscriptions",
  subscription: "Subscriptions",
  fitness: "Fitness",
  gifts: "Gifts",
  gift: "Gifts",
  miscellaneous: "Miscellaneous",
  misc: "Miscellaneous",
};

const MONTHS: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

export function localNlpSearch(query: string, currentYear = new Date().getFullYear()): NlpSearchFilters {
  const filters: NlpSearchFilters = { ai_mode: "local" };
  const queryLower = query.toLowerCase();

  // 1. Category
  for (const [stem, officialCat] of Object.entries(STEM_MAPPINGS)) {
    if (new RegExp(`\\b${stem}\\b`, "i").test(queryLower)) {
      filters.category = officialCat;
      break;
    }
  }
  if (!filters.category) {
    for (const cat of CATEGORIES) {
      if (queryLower.includes(cat.toLowerCase())) {
        filters.category = normalizeCategory(cat);
        break;
      }
    }
  }

  // 2. Amount operators
  const amtAbove = queryLower.match(/(?:above|greater than|more than|over|>=|>)\s*(?:rs\.?|₹|inr|\$|€|£)?\s*(\d+)/i);
  if (amtAbove) filters.min_amount = Number.parseFloat(amtAbove[1]);

  const amtBelow = queryLower.match(/(?:below|less than|under|<=|<)\s*(?:rs\.?|₹|inr|\$|€|£)?\s*(\d+)/i);
  if (amtBelow) filters.max_amount = Number.parseFloat(amtBelow[1]);

  if (filters.min_amount === undefined && filters.max_amount === undefined) {
    const exact = queryLower.match(/\b(?:rs\.?|₹|inr|\$|€|£)?\s*(\d+)\b/i);
    if (exact) {
      const val = Number.parseInt(exact[1], 10);
      if (val < 2020 || val > 2035) {
        filters.min_amount = val;
        filters.max_amount = val;
      }
    }
  }

  // 3. Relative / named months & years
  const now = new Date();
  if (/\bthis month\b/i.test(queryLower)) {
    filters.month = now.getMonth() + 1;
    filters.year = now.getFullYear();
  } else if (/\blast month\b/i.test(queryLower)) {
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    filters.month = prev.getMonth() + 1;
    filters.year = prev.getFullYear();
  } else {
    for (const [mName, mNum] of Object.entries(MONTHS)) {
      if (new RegExp(`\\b${mName}\\b`, "i").test(queryLower)) {
        filters.month = mNum;
        break;
      }
    }
  }

  const yearMatch = queryLower.match(/\b(20\d{2})\b/);
  if (yearMatch) {
    filters.year = Number.parseInt(yearMatch[1], 10);
  } else if (filters.month !== undefined && filters.year === undefined) {
    filters.year = currentYear;
  }

  // 4. Merchants
  const merchants = [
    "amazon",
    "flipkart",
    "swiggy",
    "zomato",
    "dmart",
    "netflix",
    "spotify",
    "uber",
    "ola",
    "starbucks",
    "reliance",
    "blinkit",
    "zepto",
  ];
  for (const m of merchants) {
    if (queryLower.includes(m)) {
      filters.merchant = m.toUpperCase();
      break;
    }
  }

  // 5. Payment modes
  if (/\bupi\b/i.test(queryLower)) filters.payment_mode = "UPI";
  else if (/\bcard\b/i.test(queryLower)) filters.payment_mode = "Card";
  else if (/\bcash\b/i.test(queryLower)) filters.payment_mode = "Cash";
  else if (/\bwallet\b/i.test(queryLower)) filters.payment_mode = "Wallet";
  else if (/\bbank transfer\b|\bnetbanking\b/i.test(queryLower)) filters.payment_mode = "Bank Transfer";

  // 6. Generic item keyword
  const itemMatch = queryLower.match(/(?:spent on|buy|bought|for)\s+([a-z0-9]+)/i);
  if (itemMatch?.[1]) {
    const val = itemMatch[1].trim();
    const isCat = CATEGORIES.some((c) => c.toLowerCase() === val);
    if (!isCat && !MONTHS[val] && !filters.merchant) {
      filters.item_name = val;
    }
  }

  return filters;
}

export function localInsights(insightsData: BudgetInsightInput[], currency = "₹"): string[] {
  const insights: string[] = [];

  for (const item of insightsData) {
    const { category, spent, limit, last_month_spent } = item;
    if (limit > 0 && spent > 0) {
      const pct = (spent / limit) * 100;
      if (pct >= 100) {
        insights.push(
          `You've exceeded your ${category} budget of ${currency}${Math.round(limit)} (Spent: ${currency}${Math.round(spent)}). Consider pausing new ${category} expenses.`
        );
      } else if (pct >= 90) {
        insights.push(
          `Warning: ${Math.round(pct)}% of your ${category} budget is used (${currency}${Math.round(limit - spent)} remaining).`
        );
      } else if (pct >= 75) {
        insights.push(
          `You've used ${Math.round(pct)}% of your ${category} budget (${currency}${Math.round(spent)} of ${currency}${Math.round(limit)}).`
        );
      }
    }

    if (last_month_spent > 0 && spent > 0) {
      const change = ((spent - last_month_spent) / last_month_spent) * 100;
      if (change > 20) {
        insights.push(
          `${category} spending is up ${Math.round(change)}% vs. last month (${currency}${Math.round(spent)} vs. ${currency}${Math.round(last_month_spent)}).`
        );
      } else if (change < -20) {
        insights.push(
          `Great job — ${category} spending dropped by ${Math.round(Math.abs(change))}% compared to last month.`
        );
      }
    }
  }

  if (insights.length === 0) {
    insights.push("Log expenses or paste bank SMS alerts to unlock personalized month-over-month comparisons.");
  }
  if (insights.length < 2) {
    insights.push("Tip: Set realistic monthly limits in the Budgets tab to get proactive browser alerts at 75%, 90%, and 100%.");
  }
  if (insights.length < 3) {
    insights.push("Tip: Use specific item lines (like 'Eggs 120' and 'Milk 60') so each transaction splits cleanly across categories.");
  }
  if (insights.length < 4) {
    insights.push("Tip: Add your own Gemini API key in Settings to enable Receipt Camera OCR and smarter natural-language search.");
  }

  return insights.slice(0, 4);
}

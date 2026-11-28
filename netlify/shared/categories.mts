export const CATEGORIES = [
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
] as const;

export type Category = (typeof CATEGORIES)[number];

export const DEFAULT_BUDGETS: Array<{ category: Category; amount_limit: number }> = [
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

const CATEGORY_MAP = new Map<string, Category>(
  CATEGORIES.map((c) => [c.toLowerCase(), c])
);

const ALIAS_MAP: Record<string, Category> = {
  "food & dining": "Dining",
  food: "Dining",
  transport: "Travel",
  commute: "Travel",
  health: "Medical",
  healthcare: "Medical",
  gym: "Fitness",
  grocery: "Groceries",
  friend: "sent money to friend",
  family: "sent money to family",
};

export function normalizeCategory(raw: string | undefined | null): Category {
  if (!raw) return "Miscellaneous";
  const key = raw.trim().toLowerCase();
  if (CATEGORY_MAP.has(key)) return CATEGORY_MAP.get(key)!;
  if (ALIAS_MAP[key]) return ALIAS_MAP[key];
  return "Miscellaneous";
}

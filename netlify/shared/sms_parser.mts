export interface ParsedSmsResult {
  amount: number;
  merchant: string;
  payment_mode: string;
  bank: string;
  date: string;
  time: string;
  transaction_id: string;
  sms_source: string;
  is_transactional: boolean;
  warning?: string;
}

const BANK_PATTERNS: Array<[RegExp, string]> = [
  [/SBI|STATE BANK/i, "SBI"],
  [/HDFC/i, "HDFC Bank"],
  [/ICICI/i, "ICICI Bank"],
  [/AXIS/i, "Axis Bank"],
  [/KOTAK/i, "Kotak Bank"],
  [/PNB|PUNJAB NATIONAL/i, "PNB"],
  [/BOB|BANK OF BARODA/i, "BOB"],
  [/PAYTM/i, "Paytm Bank"],
  [/PHONEPE/i, "PhonePe"],
  [/GPAY|GOOGLE PAY/i, "Google Pay"],
];

const KNOWN_MERCHANTS = [
  "DMART",
  "AMAZON",
  "FLIPKART",
  "SWIGGY",
  "ZOMATO",
  "UBER",
  "OLA",
  "NETFLIX",
  "SPOTIFY",
  "STARBUCKS",
  "PETROL",
  "SHELL",
  "RELIANCE",
  "BLINKIT",
  "ZEPTO",
  "BIGBASKET",
  "MYNTRA",
  "APOLLO",
];

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function parseSmsDate(cleanedText: string): string {
  const now = new Date();
  const fallback = now.toISOString().slice(0, 10);

  const alphaMatch = cleanedText.match(
    /\b(\d{1,2})[-/\s]?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[-/\s]?(\d{2,4})\b/i
  );
  if (alphaMatch) {
    const day = Number(alphaMatch[1]);
    const month = MONTH_INDEX[alphaMatch[2].toLowerCase()];
    let year = Number(alphaMatch[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  const numMatch = cleanedText.match(/\b(\d{2})[-/](\d{2})[-/](\d{2,4})\b/);
  if (numMatch) {
    const day = Number(numMatch[1]);
    const month = Number(numMatch[2]);
    let year = Number(numMatch[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  return fallback;
}

export function parseSms(smsText: string, sender = ""): ParsedSmsResult {
  const cleanedText = smsText.trim().split(/\s+/).join(" ");
  const now = new Date();

  let amount = 0;
  let merchant = "Unknown Merchant";
  let paymentMode = "UPI";
  let bank = "Unknown Bank";
  const dateStr = parseSmsDate(cleanedText);
  let timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  let txnId = "";

  // Check if message looks like OTP/promo/credit rather than a debit transaction
  const isOtpOrPromo =
    /\b(otp|one time password|verification code|valid for|do not share)\b/i.test(cleanedText) &&
    !/\b(debited|spent|paid|charged)\b/i.test(cleanedText);
  const hasDebitSignal =
    /\b(debited|debit|spent|paid|sent|txn|charged|deducted|withdrawn|purchase)\b/i.test(
      cleanedText
    );

  // 1. Detect Bank
  const senderUpper = sender.toUpperCase();
  for (const [pattern, bankName] of BANK_PATTERNS) {
    if (pattern.test(senderUpper)) {
      bank = bankName;
      break;
    }
  }
  if (bank === "Unknown Bank") {
    for (const [pattern, bankName] of BANK_PATTERNS) {
      if (pattern.test(cleanedText)) {
        bank = bankName;
        break;
      }
    }
  }

  // 2. Extract Amount
  const amtMatch = cleanedText.match(
    /(?:Rs\.?|INR|Amt\.?|₹|debited with|spent|value of)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  if (amtMatch) {
    const val = Number.parseFloat(amtMatch[1].replace(/,/g, ""));
    if (!Number.isNaN(val)) amount = val;
  } else {
    const altMatch = cleanedText.match(/([0-9,]+\.[0-9]{2})/);
    if (altMatch) {
      const val = Number.parseFloat(altMatch[1].replace(/,/g, ""));
      if (!Number.isNaN(val)) amount = val;
    }
  }

  // 3. Extract Merchant
  const merchantPatterns = [
    /\bto\s+([A-Za-z0-9\s.*#&@_-]+?)(?:\s+Ref|\s+on|\s+via|\s+from|\s+ending|\s+\.|\s*\(|$)/i,
    /\bat\s+([A-Za-z0-9\s.*#&@_-]+?)(?:\s+on|\s+via|\s+using|\s+Ref|\s+\.|\s*\(|$)/i,
    /\bVPA\s+([a-zA-Z0-9.\-_@]+)/i,
    /\binfo:\s*([A-Za-z0-9\s.*#&_-]+?)(?:\s+on|\s+via|\s+Ref|\s+\.|$)/i,
  ];
  for (const pattern of merchantPatterns) {
    const match = cleanedText.match(pattern);
    if (match?.[1]) {
      let candidate = match[1].trim();
      if (candidate.includes("@")) candidate = candidate.split("@")[0];
      candidate = candidate.split(/\s+/).join(" ");
      if (candidate && candidate.toLowerCase() !== "vpa") {
        merchant = candidate;
        break;
      }
    }
  }

  if (merchant === "Unknown Merchant" || !merchant) {
    for (const km of KNOWN_MERCHANTS) {
      if (cleanedText.toLowerCase().includes(km.toLowerCase())) {
        merchant = km;
        break;
      }
    }
  }

  // 4. Payment mode
  if (/UPI|VPA|BHIM/i.test(cleanedText)) {
    paymentMode = "UPI";
  } else if (/Credit Card|Debit Card|card ending|\b(cc|dc)\b/i.test(cleanedText)) {
    paymentMode = "Card";
  } else if (/NetBanking|Net Banking|Transfer|NEFT|RTGS|IMPS/i.test(cleanedText)) {
    paymentMode = "Bank Transfer";
  } else if (/Wallet|Paytm Wallet|PhonePe Wallet/i.test(cleanedText)) {
    paymentMode = "Wallet";
  } else if (/Cash/i.test(cleanedText)) {
    paymentMode = "Cash";
  }

  // 5. Transaction Reference ID
  const txnPatterns = [
    /(?:UPI Ref|Ref No|Ref|Txn ID|Txn|Reference)\s*[:\-#]?\s*([A-Za-z0-9]+)/i,
    /(?:UPI\s+Ref\s+No\s+)([0-9]+)/i,
  ];
  for (const pattern of txnPatterns) {
    const tMatch = cleanedText.match(pattern);
    if (tMatch?.[1]) {
      txnId = tMatch[1].trim();
      break;
    }
  }

  // 6. Time
  const timeMatch = cleanedText.match(/\b(\d{2}:\d{2}(?::\d{2})?)\b/);
  if (timeMatch?.[1]) {
    const parts = timeMatch[1].split(":");
    timeStr = `${parts[0].padStart(2, "0")}:${parts[1].padStart(2, "0")}`;
  }

  const isTransactional = !isOtpOrPromo && (hasDebitSignal || amount > 0);
  const result: ParsedSmsResult = {
    amount,
    merchant: merchant.toUpperCase(),
    payment_mode: paymentMode,
    bank,
    date: dateStr,
    time: timeStr,
    transaction_id: txnId,
    sms_source: sender.trim() || "SMS Paste",
    is_transactional: isTransactional,
  };

  if (isOtpOrPromo) {
    result.warning = "This message looks like an OTP or promotional text rather than a debit alert.";
  }

  return result;
}

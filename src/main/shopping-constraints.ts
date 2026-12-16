// Deterministic shopping-constraint binding from words the user typed.
// The model may propose a search, but size/gender/budget/color constraints
// are literal user parameters: the host binds them, carries them across
// turns, builds the query from them, and verifies observed offers against
// them. Budget is a numeric maximum verified against observed price, never
// merely a search keyword. Nothing here is site-specific.

export interface ShoppingConstraints {
  item?: string;
  gender?: 'boy' | 'girl' | 'men' | 'women' | 'kids';
  size?: string;
  maxBudget?: number;
  currency?: string;
  color?: string;
  brandRequired: boolean;
  brand?: string;
}

const COLORS = ['black','white','red','blue','green','yellow','pink','purple','gray','grey','brown','orange','silver','gold','navy','beige'];
const ITEMS = ['sneakers','sneaker','shoes','shoe','boots','boot','sandals','sandal','jacket','coat','dress','shirt','pants','jeans','backpack','watch','headphones','laptop','phone','tablet','bike','bicycle','toy','book'];
const GENDER: [RegExp, ShoppingConstraints['gender']][] = [
  [/\b(boy|boys|boy's|boys')\b/i, 'boy'],
  [/\b(girl|girls|girl's|girls')\b/i, 'girl'],
  [/\b(men|mens|men's|male)\b/i, 'men'],
  [/\b(women|womens|women's|female|ladies)\b/i, 'women'],
  [/\b(kid|kids|child|children|toddler|baby)\b/i, 'kids'],
];

// Later user messages refine earlier ones; a field only overwrites when the
// newer text actually states it, so "size 7" then "sneaker under $50"
// keeps both.
export function parseShoppingConstraints(texts: string[]): ShoppingConstraints {
  const out: ShoppingConstraints = { brandRequired: false };
  for (const text of texts) {
    const t = ' ' + text.toLowerCase() + ' ';
    const size = t.match(/\bsize\s*(\d+(?:\.\d+)?[a-z]?)\b/) ?? t.match(/\b(\d+(?:\.\d+)?)\s*(?:码|size)\b/);
    if (size) out.size = size[1];
    const budget = t.match(/(?:under|below|less than|max(?:imum)?|up to|at most|no more than|<=?)\s*\$?\s*(\d+(?:\.\d{1,2})?)/)
      ?? t.match(/\$\s*(\d+(?:\.\d{1,2})?)\s*(?:max|maximum|or less|budget)/);
    if (budget) { out.maxBudget = Number(budget[1]); out.currency = 'USD'; }
    for (const [re, gender] of GENDER) if (re.test(t)) { out.gender = gender; break; }
    for (const color of COLORS) if (new RegExp(`\\b${color}\\b`).test(t)) out.color = color === 'grey' ? 'gray' : color;
    for (const item of ITEMS) if (new RegExp(`\\b${item}\\b`).test(t)) { out.item = item; break; }
    if (/\bno brand\b|\bany brand\b|\bbrand (?:not|isn't|is not) required\b/.test(t)) {
      out.brandRequired = false; out.brand = undefined;
    }
    const brand = t.match(/\bonly\s+([a-z][a-z0-9-]{1,30})\s+brand\b/) ?? t.match(/\bbrand\s*[:=]\s*([a-z][a-z0-9-]{1,30})\b/);
    if (brand) { out.brandRequired = true; out.brand = brand[1]; }
  }
  return out;
}

export function hasShoppingConstraints(c: ShoppingConstraints): boolean {
  return !!(c.item || c.size || c.maxBudget !== undefined || c.gender || c.color);
}

// Query carries gender/size/color/item terms. Budget is deliberately not a
// query keyword: it is enforced against observed prices during verification.
export function shoppingQuery(c: ShoppingConstraints, modelQuery?: string): string {
  const parts: string[] = [];
  if (c.gender) parts.push(c.gender === 'boy' ? 'boys' : c.gender === 'girl' ? 'girls' : c.gender);
  if (c.color) parts.push(c.color);
  if (c.item) parts.push(c.item);
  if (c.brandRequired && c.brand) parts.push(c.brand);
  if (c.size) parts.push('size', c.size);
  const built = parts.join(' ').trim();
  if (built) return built;
  return (modelQuery ?? '').replace(/\b(?:under|below|less than|max)\s*\$?\d+(?:\.\d+)?/gi, '').replace(/\s+/g, ' ').trim();
}

export interface ObservedOfferEvidence {
  title?: string;
  price?: number;
  currency?: string;
  sizesAvailable?: string[];
  genderText?: string;
  colorText?: string;
  brandText?: string;
  availability?: string;
  sponsored?: boolean;
  url?: string;
}

export interface ConstraintVerdict {
  status: 'verified' | 'rejected' | 'unverified';
  reasons: string[];
  missing: string[];
}

const GENDER_WORDS: Record<string, string[]> = {
  boy: ['boy', 'boys', "boy's", 'big boys', 'little boys'],
  girl: ['girl', 'girls', "girl's", 'big girls', 'little girls'],
  men: ['men', "men's", 'mens', 'male'],
  women: ['women', "women's", 'womens', 'female', 'ladies'],
  kids: ['kid', 'kids', 'child', 'children', 'toddler', 'youth', 'boys', 'girls'],
};

export function verifyOffer(c: ShoppingConstraints, o: ObservedOfferEvidence): ConstraintVerdict {
  const reasons: string[] = [];
  const missing: string[] = [];
  const hay = `${o.title ?? ''} ${o.genderText ?? ''}`.toLowerCase();
  if (c.maxBudget !== undefined) {
    if (o.price === undefined) missing.push('price not observed');
    else if (o.price > c.maxBudget) reasons.push(`price ${o.price} exceeds max budget ${c.maxBudget}`);
  }
  if (c.size) {
    if (!o.sizesAvailable?.length) missing.push(`size ${c.size} availability not observed`);
    else if (!o.sizesAvailable.some(s => s.toLowerCase() === c.size!.toLowerCase()))
      reasons.push(`size ${c.size} not in observed sizes (${o.sizesAvailable.join(', ')})`);
  }
  if (c.gender) {
    const wanted = GENDER_WORDS[c.gender];
    const others = Object.entries(GENDER_WORDS)
      .filter(([g]) => g !== c.gender && !(c.gender === 'kids' && (g === 'boy' || g === 'girl')))
      .flatMap(([, words]) => words);
    const hasWanted = wanted.some(w => hay.includes(w));
    const hasOther = others.some(w => new RegExp(`\\b${w.replace(/'/g, "'")}\\b`).test(hay));
    if (hasOther && !hasWanted) reasons.push(`gender/age group does not match ${c.gender}`);
    else if (!hasWanted) missing.push(`gender/age group ${c.gender} not evidenced`);
  }
  if (c.color) {
    const colorHay = `${o.title ?? ''} ${o.colorText ?? ''}`.toLowerCase();
    if (!colorHay.includes(c.color)) missing.push(`color ${c.color} not evidenced`);
  }
  if (c.brandRequired && c.brand) {
    const brandHay = `${o.title ?? ''} ${o.brandText ?? ''}`.toLowerCase();
    if (!brandHay.includes(c.brand)) reasons.push(`brand ${c.brand} not evidenced`);
  }
  if (o.availability && /out of stock|sold out|unavailable/i.test(o.availability))
    reasons.push('observed out of stock');
  return { status: reasons.length ? 'rejected' : missing.length ? 'unverified' : 'verified', reasons, missing };
}

// A correction about an already-open browser task continues that task even
// when the user attaches a screenshot as evidence. Document OCR is only for
// explicit read/extract/translate-the-image requests.
export function isBrowserContinuationWithAttachment(input: {
  hasBrowserSession: boolean;
  previousKind?: string;
  hasAttachment: boolean;
  text: string;
}): boolean {
  if (!input.hasBrowserSession || !input.hasAttachment) return false;
  if (input.previousKind && !['web', 'computer'].includes(input.previousKind)) return false;
  const t = input.text.toLowerCase();
  if (/\b(read|extract|ocr|transcribe|translate|summarize|describe)\b[^.]*\b(image|photo|screenshot|picture|attachment|document)\b/.test(t)) return false;
  if (/\b(what does|what is in|what's in)\b[^.]*\b(image|photo|screenshot|picture)\b/.test(t)) return false;
  return true;
}

export interface BrandProfile {
  name: string;
  /** Name fragments commonly copied into fake domains. */
  tokens: readonly string[];
  /** Domains the brand really uses. A host on one of these is never flagged. */
  officialDomains: readonly string[];
}

/**
 * Small, conservative watch-list used by the look-alike domain check.
 * It is a heuristic, not an exhaustive registry: add brands and official
 * domains here as needed. Ambiguous words (for example "dana") are left out
 * on purpose to avoid false alarms.
 */
export const BRAND_PROFILES: readonly BrandProfile[] = [
  { name: "BCA", tokens: ["bca", "klikbca"], officialDomains: ["bca.co.id", "klikbca.com"] },
  { name: "BRI", tokens: ["bri", "brimo"], officialDomains: ["bri.co.id"] },
  { name: "BNI", tokens: ["bni"], officialDomains: ["bni.co.id"] },
  { name: "Bank Mandiri", tokens: ["mandiri"], officialDomains: ["bankmandiri.co.id"] },
  { name: "BSI", tokens: ["bsi"], officialDomains: ["bankbsi.co.id"] },
  { name: "CIMB Niaga", tokens: ["cimbniaga"], officialDomains: ["cimbniaga.co.id"] },
  { name: "Danamon", tokens: ["danamon"], officialDomains: ["danamon.co.id"] },
  { name: "Permata Bank", tokens: ["permatabank"], officialDomains: ["permatabank.com"] },
  { name: "OVO", tokens: ["ovo"], officialDomains: ["ovo.id"] },
  { name: "GoPay", tokens: ["gopay", "gojek"], officialDomains: ["gopay.co.id", "gojek.com"] },
  {
    name: "Shopee",
    tokens: ["shopee", "shopeepay"],
    officialDomains: ["shopee.co.id", "shopee.com", "shopeepay.co.id"],
  },
  { name: "Tokopedia", tokens: ["tokopedia"], officialDomains: ["tokopedia.com"] },
  { name: "Lazada", tokens: ["lazada"], officialDomains: ["lazada.co.id", "lazada.com"] },
  { name: "JNE", tokens: ["jne"], officialDomains: ["jne.co.id"] },
  { name: "SiCepat", tokens: ["sicepat"], officialDomains: ["sicepat.com"] },
  { name: "Telkomsel", tokens: ["telkomsel"], officialDomains: ["telkomsel.com"] },
  { name: "PayPal", tokens: ["paypal"], officialDomains: ["paypal.com"] },
  { name: "Apple", tokens: ["apple", "icloud"], officialDomains: ["apple.com", "icloud.com"] },
  { name: "Facebook", tokens: ["facebook"], officialDomains: ["facebook.com", "fb.com"] },
  { name: "Instagram", tokens: ["instagram"], officialDomains: ["instagram.com"] },
  {
    name: "WhatsApp",
    tokens: ["whatsapp"],
    officialDomains: ["whatsapp.com", "whatsapp.net", "wa.me"],
  },
  { name: "Netflix", tokens: ["netflix"], officialDomains: ["netflix.com"] },
  {
    name: "BPJS",
    tokens: ["bpjs"],
    officialDomains: ["bpjsketenagakerjaan.go.id", "bpjs-kesehatan.go.id"],
  },
  { name: "Polri", tokens: ["polri"], officialDomains: ["polri.go.id"] },
];

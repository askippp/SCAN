import type { IndicatorCategory } from "./schemas.ts";

/**
 * Indicators in the same group are related (for example urgency and threats are
 * both "pressure"), so the scoring engine does not add them up one-to-one.
 */
export type IndicatorGroup = "data_request" | "impersonation" | "pressure" | "link" | "other";

export interface IndicatorDefinition {
  label: string;
  /** Fallback explanation used when the AI does not supply a usable one. */
  description: string;
  group: IndicatorGroup;
  weight: number;
}

export const INDICATOR_DEFINITIONS: Record<IndicatorCategory, IndicatorDefinition> = {
  credential_request: {
    label: "OTP / credential request",
    description: "The message asks for an OTP, PIN, password or similar secret.",
    group: "data_request",
    weight: 35,
  },
  sensitive_info_request: {
    label: "Sensitive information request",
    description: "The message asks for personal or financial details.",
    group: "data_request",
    weight: 25,
  },
  impersonation: {
    label: "Identity impersonation",
    description: "The sender pretends to be a trusted person, brand or institution.",
    group: "impersonation",
    weight: 20,
  },
  lookalike_domain: {
    label: "Look-alike domain",
    description: "The domain imitates a well-known brand but is not one of its known official domains.",
    group: "impersonation",
    weight: 25,
  },
  urgency: {
    label: "Urgency / time pressure",
    description: "The message pushes you to act immediately.",
    group: "pressure",
    weight: 12,
  },
  threat_consequence: {
    label: "Threat of consequences",
    description: "The message threatens blocking, fines or other negative consequences.",
    group: "pressure",
    weight: 15,
  },
  psychological_manipulation: {
    label: "Psychological manipulation",
    description: "The message plays on fear, greed, curiosity or authority.",
    group: "pressure",
    weight: 10,
  },
  suspicious_link: {
    label: "Suspicious link",
    description: "The message pushes you to open a link that looks unsafe.",
    group: "link",
    weight: 15,
  },
  safe_browsing_match: {
    label: "Flagged by Google Safe Browsing",
    description: "Google Safe Browsing lists this URL as unsafe.",
    group: "link",
    weight: 75,
  },
  ip_address_host: {
    label: "IP address instead of a domain",
    description: "The link points to a raw IP address instead of a normal domain name.",
    group: "link",
    weight: 20,
  },
  punycode_domain: {
    label: "Internationalised (punycode) domain",
    description: "The domain uses punycode, which is often used for look-alike characters.",
    group: "link",
    weight: 20,
  },
  credentials_in_url: {
    label: "Credentials embedded in URL",
    description: "The URL contains a user@ section that can hide the real destination.",
    group: "link",
    weight: 20,
  },
  excessive_subdomains: {
    label: "Excessive subdomains",
    description: "The URL stacks many subdomains, a common way to disguise the real domain.",
    group: "link",
    weight: 10,
  },
  suspicious_tld: {
    label: "Frequently abused domain ending",
    description: "The domain ends with a TLD that is frequently abused for scams.",
    group: "link",
    weight: 10,
  },
  url_shortener: {
    label: "Shortened link",
    description: "A URL shortener hides the real destination of the link.",
    group: "link",
    weight: 10,
  },
  sensitive_keywords_in_url: {
    label: "Sensitive keywords in URL",
    description: "The URL contains words such as login, verify or secure, often used in fake pages.",
    group: "link",
    weight: 8,
  },
  insecure_protocol: {
    label: "Unencrypted connection (HTTP)",
    description: "The link uses plain HTTP, so traffic is not encrypted.",
    group: "link",
    weight: 5,
  },
  unusual_encoding: {
    label: "Unusual URL encoding",
    description: "The URL uses odd or repeated encoding that can hide its real destination.",
    group: "link",
    weight: 10,
  },
  redirect_parameter: {
    label: "Redirect to another site",
    description: "The URL carries a parameter that sends the visitor on to a different website.",
    group: "link",
    weight: 12,
  },
  nonstandard_port: {
    label: "Unusual port number",
    description: "The link uses a non-standard port, which legitimate sites rarely do.",
    group: "link",
    weight: 8,
  },
  other_social_engineering: {
    label: "Other social-engineering technique",
    description: "The message uses another social-engineering technique.",
    group: "other",
    weight: 8,
  },
};

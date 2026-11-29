export interface NavItem {
    label: string;
    href: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
    { label: "Scan Detector", href: "/" },
    { label: "Scan Education", href: "/education" },
    { label: "Scan Emergency", href: "/emergency" },
];
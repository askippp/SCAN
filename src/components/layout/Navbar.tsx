import { NAV_ITEMS } from "@/constants/navigation";
import { Logo } from "@/components/ui/Logo";
import { NavLink } from "@/components/ui/NavLink";

export function Navbar() {
    return (
        <header className="px-4 pt-4 sm:px-6 sm:pt-5">
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-3 rounded-3xl border border-white/70 bg-white/40 px-5 py-3 backdrop-blur-md md:grid md:grid-cols-[1fr_auto_1fr] md:rounded-full md:px-8">
            <Logo />
            <nav aria-label="Navigasi utama" className="flex items-center gap-1">
            {NAV_ITEMS.map((item) => (
                <NavLink key={item.href} href={item.href}>
                {item.label}
                </NavLink>
            ))}
            </nav>
            {/* Kolom kosong agar menu tetap berada di tengah pada layar md ke atas */}
            <div aria-hidden="true" className="hidden md:block" />
        </div>
        </header>
    );
}
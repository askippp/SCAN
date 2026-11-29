"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";

interface NavLinkProps {
    href: string;
    children: React.ReactNode;
}

export function NavLink({ href, children }: NavLinkProps) {
    const pathname = usePathname();
    const isActive = pathname === href;

    return (
        <Link
        href={href}
        aria-current={isActive ? "page" : undefined}
        className={cn(
            "whitespace-nowrap rounded-full px-4 py-2.5 text-xs font-medium text-brand-800 transition-colors sm:px-6 sm:text-sm",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900",
            isActive ? "bg-white shadow-sm" : "hover:bg-white/50",
        )}
        >
            {children}
        </Link>
    );
}
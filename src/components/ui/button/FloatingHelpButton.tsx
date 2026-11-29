import Link from "next/link";
import { Headset } from "lucide-react";

export function FloatingHelpButton() {
    return (
        <Link
            href="/emergency"
            aria-label="Bantuan darurat"
            className="fixed bottom-6 right-6 z-50 flex size-14 items-center justify-center rounded-full bg-accent-purple text-white shadow-lg transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900"
        >
            <Headset className="size-6" />
        </Link>
    );
}
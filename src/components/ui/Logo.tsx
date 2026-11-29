import Image from "next/image";
import Link from "next/link";

export function Logo() {
    return (
        <Link
        href="/"
        className="inline-flex rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-900"
        >
        <Image
            src="/images/logo.png"
            alt="SCAN"
            width={150}
            height={25}
            priority
            className="h-10 w-auto"
        />
        </Link>
    );
}
import Image from "next/image";
import { cn } from "@/lib/cn";

interface BackgroundImageProps {
    src: string;
    className?: string;
}

export function BackgroundImage({ src, className }: BackgroundImageProps) {
    return (
        <div aria-hidden="true" className={cn("absolute inset-x-0 top-0 -z-10", className)}>
        <Image
            src={src}
            alt=""
            fill
            priority
            sizes="100vw"
            className="object-cover"
        />
        </div>
    );
}
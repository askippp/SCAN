import Image from "next/image";
import type { NewsArticle } from "@/types/news";

interface NewsCardProps {
    article: NewsArticle;
}

export function NewsCard({ article }: NewsCardProps) {
    const { title, excerpt, imageSrc, source, url } = article;

    return (
        <article className="flex h-full flex-col rounded-2xl bg-surface-card p-4 shadow-sm">
            <div className="relative aspect-video overflow-hidden rounded-xl">
                <Image
                src={imageSrc}
                alt=""
                fill
                sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                className="object-cover"
                />
            </div>

            <div className="mt-4 flex-1">
                <h3 className="mt-1 line-clamp-3 text-lg font-semibold leading-snug text-brand-900">
                {title}
                </h3>
                <p className="mt-3 line-clamp-4 text-sm leading-relaxed text-brand-900/70">
                {excerpt}
                </p>
            </div>

            <hr className="mt-4 border-white" />

            <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="mx-auto mt-4 block w-3/4 rounded-full bg-linear-to-r from-accent-purple to-accent-blue px-6 py-2.5 text-center text-sm font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900"
            >
                Baca Selengkapnya
                <span className="sr-only">
                {" "}
                di {source}: {title} (tab baru)
                </span>
            </a>
        </article>
    );
}
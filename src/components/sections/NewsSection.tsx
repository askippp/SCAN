import { NEWS_ARTICLES } from "@/constants/news";
import { NewsCard } from "@/components/ui/card/NewsCard";

export function NewsSection() {
    return (
        <section
        aria-labelledby="news-title"
        className="mx-auto w-full max-w-6xl px-4 pb-24 pt-6 sm:px-6"
        >
        <h2 id="news-title" className="sr-only">
            Berita terbaru seputar penipuan digital
        </h2>
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {NEWS_ARTICLES.map((article) => (
            <li key={article.id}>
                <NewsCard article={article} />
            </li>
            ))}
        </ul>
        </section>
    );
}
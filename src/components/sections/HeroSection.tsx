export function HeroSection() {
    return (
        <section
        aria-labelledby="hero-title"
        className="mx-auto max-w-3xl px-6 pt-14 text-center sm:pt-20"
        >
        <h1
        id="hero-title"
        className="text-4xl font-bold leading-tight tracking-tight text-brand-800 sm:text-5xl"
        >
            Scam Checking
            <br className="hidden sm:block" /> and Awareness Navigator
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-sm leading-relaxed text-brand-800 sm:text-base">
            SCAN is a free, AI-powered phishing detector that identifies potential
            scams in messages and links within seconds, while also revealing the
            reasons behind the threats.
        </p>
        </section>
    );
}
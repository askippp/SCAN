import { Navbar } from "@/components/layout/Navbar";
import { AgentPanel } from "@/components/sections/AgentPanel";
import { HeroSection } from "@/components/sections/HeroSection";
import { NewsSection } from "@/components/sections/NewsSection";
import { BackgroundImage } from "@/components/ui/BackgroundImage";
import { FloatingHelpButton } from "@/components/ui/button/FloatingHelpButton";

export default function HomePage() {
  return (
    <main>
      <div className="relative isolate overflow-hidden pb-10">
        <BackgroundImage src="/images/hero-bg.png" className="h-[78%]" />
        <Navbar />
        <HeroSection />
        <AgentPanel />
      </div>
      <NewsSection />
      <FloatingHelpButton />
    </main>
  );
}
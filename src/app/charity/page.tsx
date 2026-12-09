import type { Metadata } from "next";
import { Zilla_Slab, Spectral, Libre_Franklin } from "next/font/google";
import Screen from "./Screen";
import "./charity.css";

// PUBLIC — the charity screen for a TV at the bar.
export const metadata: Metadata = {
  title: "Charity borrel",
  description: "Live donation total at the charity borrel",
};

const display = Zilla_Slab({ subsets: ["latin"], weight: "700", variable: "--font-zilla" });
const body = Spectral({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-spectral" });
const agate = Libre_Franklin({ subsets: ["latin"], weight: "500", variable: "--font-franklin" });

export default function CharityPage() {
  return (
    <div className={`${display.variable} ${body.variable} ${agate.variable}`}>
      <Screen />
    </div>
  );
}

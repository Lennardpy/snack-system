import type { Metadata } from "next";
import { Big_Shoulders, Libre_Franklin } from "next/font/google";
import Screen from "./Screen";
import "./charity.css";

// PUBLIC — the charity screen for a TV at the bar.
export const metadata: Metadata = {
  title: "Charity borrel",
  description: "Live donation total at the charity borrel",
};

// A condensed scoreboard face for the figures and names, a sturdy sans for the rest.
const display = Big_Shoulders({ subsets: ["latin"], variable: "--font-shoulders" });
const body = Libre_Franklin({ subsets: ["latin"], variable: "--font-franklin" });

export default function CharityPage() {
  return (
    <div className={`${display.variable} ${body.variable}`}>
      <Screen />
    </div>
  );
}

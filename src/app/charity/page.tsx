import type { Metadata } from "next";
import Screen from "./Screen";

// PUBLIC — the charity screen for a TV at the bar.
export const metadata: Metadata = {
  title: "Charity borrel — Stress",
  description: "Live donation total at the charity borrel",
};

export default function CharityPage() {
  return <Screen />;
}

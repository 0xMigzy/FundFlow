import type { Metadata } from "next";

import { PageHeading } from "@/components/page-heading";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return <PageHeading>Portfolio</PageHeading>;
}

import type { Metadata } from "next";

import { PageHeading } from "@/components/page-heading";

export const metadata: Metadata = { title: "Spot + perp" };

export default function SpotPerpPage() {
  return <PageHeading>Spot + perp</PageHeading>;
}

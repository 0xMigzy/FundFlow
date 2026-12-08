import type { Metadata } from "next";

import { PageHeading } from "@/components/page-heading";

export const metadata: Metadata = { title: "Perp + perp" };

export default function PerpPerpPage() {
  return <PageHeading>Perp + perp funding scanner</PageHeading>;
}
